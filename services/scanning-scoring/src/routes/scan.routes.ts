import { Router, type Request, type Response } from "express";
import multer from "multer";
import { requireCandidateOrStaff, requireStaff } from "../auth";
import { HttpError } from "../errors";
import {
  getCandidateResults,
  getSheetStatus,
  listScannedSheets,
  listScoringResults,
} from "../services/scan-query.service";
import {
  completeSheetBatch,
  getSheetBatchStatus,
  initiateSheetBatch,
  uploadScannedSheet,
  uploadSheetToBatch,
} from "../services/sheet-upload.service";
import { getSheetImage } from "../storage/s3";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      callback(new HttpError("Only JPEG, PNG, and WebP sheet images are accepted.", 400));
      return;
    }
    callback(null, true);
  },
});

function sendError(response: Response, error: unknown): void {
  if (error instanceof HttpError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("Scanning API request failed:", error);
  response.status(500).json({ error: "An unexpected scanning error occurred." });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAnswers(value: unknown): unknown {
  if (typeof value !== "string") {
    throw new HttpError("The multipart answers field must contain JSON.", 400);
  }
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new HttpError("The answers field contains invalid JSON.", 400);
  }
}

export const scanRouter = Router();

scanRouter.get("/sheets", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ sheets: await listScannedSheets() });
  } catch (error) {
    sendError(response, error);
  }
});

scanRouter.post(
  "/sheets",
  uploadImage.single("image"),
  async (request: Request, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const body: unknown = request.body;
    if (!isRecord(body)) {
      response.status(400).json({ error: "Multipart form fields are required." });
      return;
    }
    const { candidateId, allocationId } = body;
    if (
      typeof candidateId !== "string" ||
      !uuidPattern.test(candidateId) ||
      typeof allocationId !== "string" ||
      !uuidPattern.test(allocationId)
    ) {
      response
        .status(400)
        .json({ error: "candidateId and allocationId must be valid UUIDs." });
      return;
    }
    if (!request.file) {
      response.status(400).json({ error: "The image file is required." });
      return;
    }

    try {
      const result = await uploadScannedSheet({
        candidateId,
        allocationId,
        answers: parseAnswers(body.answers),
        traceId: response.locals.traceId,
        image: {
          buffer: request.file.buffer,
          mimetype: request.file.mimetype,
        },
      });
      response.status(result.duplicate ? 200 : 201).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.post("/batches", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body = request.body as Record<string, unknown> | null;
  if (!isRecord(body)) {
    response.status(400).json({ error: "Request body must be a JSON object." });
    return;
  }
  try {
    const result = await initiateSheetBatch({
      batchExternalRef:
        typeof body.batchExternalRef === "string" ? body.batchExternalRef : "",
      examId: typeof body.examId === "string" ? body.examId : "",
      shiftId: typeof body.shiftId === "string" ? body.shiftId : "",
      expectedSheetCount: Number(body.expectedSheetCount),
      traceId: response.locals.traceId as string,
    });
    response.status(result.resumed ? 200 : 201).json(result);
  } catch (error) {
    sendError(response, error);
  }
});

scanRouter.get(
  "/batches/:batchId",
  async (request: Request<{ batchId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    try {
      const status = await getSheetBatchStatus(request.params.batchId);
      if (!status) {
        response.status(404).json({ error: "Batch not found." });
        return;
      }
      response.status(200).json(status);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.post(
  "/batches/:batchId/sheets",
  uploadImage.single("image"),
  async (request: Request<{ batchId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const body = request.body as unknown;
    if (!isRecord(body) || !request.file) {
      response.status(400).json({ error: "Multipart fields and image are required." });
      return;
    }
    try {
      const result = await uploadSheetToBatch({
        batchId: request.params.batchId,
        scanIndex: Number(body.scanIndex),
        candidateId: typeof body.candidateId === "string" ? body.candidateId : "",
        allocationId: typeof body.allocationId === "string" ? body.allocationId : "",
        answers: parseAnswers(body.answers),
        traceId: response.locals.traceId as string,
        image: {
          buffer: request.file.buffer,
          mimetype: request.file.mimetype,
        },
      });
      response.status(result.duplicate ? 200 : 201).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.post(
  "/batches/:batchId/complete",
  async (request: Request<{ batchId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    try {
      const result = await completeSheetBatch(
        request.params.batchId,
        response.locals.traceId as string,
      );
      response.status(200).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.get(
  "/sheets/:sheetId/image",
  async (request: Request<{ sheetId: string }>, response: Response) => {
    const { sheetId } = request.params;
    if (!uuidPattern.test(sheetId)) {
      response.status(400).json({ error: "sheetId must be a valid UUID." });
      return;
    }

    try {
      const status = await getSheetStatus(sheetId);
      if (!status) {
        response.status(404).json({ error: "Scanned sheet not found." });
        return;
      }
      if (!requireCandidateOrStaff(response, status.candidateId)) {
        return;
      }
      const file = await getSheetImage(status.objectStorageKey);
      response.setHeader("Content-Type", file.contentType);
      response.setHeader("X-Image-SHA256", status.imageSha256);
      response.status(200).send(file.buffer);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.get(
  "/sheets/:sheetId/status",
  async (request: Request<{ sheetId: string }>, response: Response) => {
    const { sheetId } = request.params;
    if (!uuidPattern.test(sheetId)) {
      response.status(400).json({ error: "sheetId must be a valid UUID." });
      return;
    }

    try {
      const status = await getSheetStatus(sheetId);
      if (!status) {
        response.status(404).json({ error: "Scanned sheet not found." });
        return;
      }
      if (!requireCandidateOrStaff(response, status.candidateId)) {
        return;
      }
      response.status(200).json(status);
    } catch (error) {
      sendError(response, error);
    }
  },
);

scanRouter.get("/results", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ results: await listScoringResults() });
  } catch (error) {
    sendError(response, error);
  }
});

scanRouter.get(
  "/results/:candidateId",
  async (request: Request<{ candidateId: string }>, response: Response) => {
    const { candidateId } = request.params;
    if (!uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "candidateId must be a valid UUID." });
      return;
    }
    if (!requireCandidateOrStaff(response, candidateId)) {
      return;
    }

    try {
      response.status(200).json({
        results: await getCandidateResults(candidateId),
      });
    } catch (error) {
      sendError(response, error);
    }
  },
);
