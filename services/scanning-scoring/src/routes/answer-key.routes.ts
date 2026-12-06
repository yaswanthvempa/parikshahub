import { Router, type Request, type Response } from "express";
import { requireStaff } from "../auth";
import { HttpError } from "../errors";
import {
  createAnswerKey,
  getAnswerKey,
  listAnswerKeys,
  rescoreSheetsForAnswerKey,
  validateAnswerKeyQuestions,
} from "../services/answer-key.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof HttpError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("Answer key API request failed:", error);
  response.status(500).json({ error: "An unexpected answer key error occurred." });
}

export const answerKeyRouter = Router();

answerKeyRouter.get("/", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ answerKeys: await listAnswerKeys() });
  } catch (error) {
    sendError(response, error);
  }
});

answerKeyRouter.post("/", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body: unknown = request.body;
  if (!isRecord(body)) {
    response.status(400).json({ error: "The request body must be a JSON object." });
    return;
  }

  const { examId, shiftId, version } = body;
  if (
    typeof examId !== "string" ||
    !uuidPattern.test(examId) ||
    typeof shiftId !== "string" ||
    !uuidPattern.test(shiftId) ||
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    response.status(400).json({
      error: "examId and shiftId must be UUIDs and version must be a positive integer.",
    });
    return;
  }

  try {
    const questions = validateAnswerKeyQuestions(body.questions);
    const key = await createAnswerKey({ examId, shiftId, version, questions });
    response.status(201).json(key);
  } catch (error) {
    sendError(response, error);
  }
});

answerKeyRouter.post(
  "/:examId/:shiftId/:version/rescore",
  async (
    request: Request<{ examId: string; shiftId: string; version: string }>,
    response: Response,
  ) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { examId, shiftId, version: versionText } = request.params;
    const version = Number(versionText);
    if (
      !uuidPattern.test(examId) ||
      !uuidPattern.test(shiftId) ||
      !/^[1-9]\d*$/.test(versionText) ||
      !Number.isSafeInteger(version)
    ) {
      response.status(400).json({ error: "Answer key identifiers are invalid." });
      return;
    }

    try {
      const result = await rescoreSheetsForAnswerKey({
        examId,
        shiftId,
        version,
        traceId: response.locals.traceId as string,
      });
      response.status(202).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

answerKeyRouter.get(
  "/:examId/:shiftId/:version",
  async (
    request: Request<{ examId: string; shiftId: string; version: string }>,
    response: Response,
  ) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { examId, shiftId, version: versionText } = request.params;
    const version = Number(versionText);
    if (
      !uuidPattern.test(examId) ||
      !uuidPattern.test(shiftId) ||
      !/^[1-9]\d*$/.test(versionText) ||
      !Number.isSafeInteger(version)
    ) {
      response.status(400).json({ error: "Answer key identifiers are invalid." });
      return;
    }

    try {
      const key = await getAnswerKey({ examId, shiftId, version });
      if (!key) {
        response.status(404).json({ error: "Answer key version not found." });
        return;
      }
      response.status(200).json(key);
    } catch (error) {
      sendError(response, error);
    }
  },
);
