import { Router, type Request, type Response } from "express";
import { requireCandidateOrStaff, requireStaff } from "../auth";
import {
  AdmitCardServiceError,
  getAdmitCard,
  getAdmitCardPdfBuffer,
  issueAdmitCard,
  listAdmitCardRuns,
  listAdmitCards,
  startAdmitCardRun,
  verifyAdmitCard,
  withdrawAdmitCard,
} from "../services/admit-card.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function sendError(response: Response, error: unknown): void {
  if (error instanceof AdmitCardServiceError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }

  console.error("Admit card API request failed:", error);
  response.status(500).json({ error: "An unexpected admit card error occurred." });
}

export const admitCardRouter = Router();

admitCardRouter.get(
  "/verify/:token",
  async (request: Request<{ token: string }>, response: Response) => {
    const { token } = request.params;
    if (!tokenPattern.test(token)) {
      response.status(400).json({ verified: false, error: "Invalid QR token." });
      return;
    }

    try {
      const admitCard = await verifyAdmitCard(token);
      if (!admitCard) {
        response.status(404).json({
          verified: false,
          error: "Admit card is invalid, replaced, or withdrawn.",
        });
        return;
      }
      response.status(200).json({ verified: true, admitCard });
    } catch (error) {
      sendError(response, error);
    }
  },
);

admitCardRouter.get("/runs", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ runs: await listAdmitCardRuns() });
  } catch (error) {
    sendError(response, error);
  }
});

admitCardRouter.post("/runs", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body = (request.body ?? {}) as Record<string, unknown>;
  const examId = typeof body.examId === "string" && body.examId.trim() ? body.examId.trim() : undefined;
  if (examId !== undefined && !uuidPattern.test(examId)) {
    response.status(400).json({ error: "examId must be a valid UUID." });
    return;
  }

  try {
    const run = await startAdmitCardRun({
      examId,
      priority: body.priority === true,
      forceReissue: body.forceReissue === true,
      traceId: response.locals.traceId as string | undefined,
    });
    response.status(202).json(run);
  } catch (error) {
    sendError(response, error);
  }
});

admitCardRouter.get("/list", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ admitCards: await listAdmitCards() });
  } catch (error) {
    sendError(response, error);
  }
});

admitCardRouter.post(
  "/:candidateId/withdraw",
  async (request: Request<{ candidateId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { candidateId } = request.params;
    if (!uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "candidateId must be a valid UUID." });
      return;
    }

    try {
      const result = await withdrawAdmitCard(
        candidateId,
        response.locals.traceId as string | undefined,
      );
      response.status(200).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

admitCardRouter.get(
  "/:candidateId/pdf",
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
      const file = await getAdmitCardPdfBuffer(candidateId);
      response.setHeader("Content-Type", "application/pdf");
      response.setHeader(
        "Content-Disposition",
        `attachment; filename="${file.filename}"`,
      );
      if (file.sha256) {
        response.setHeader("X-PDF-SHA256", file.sha256);
      }
      response.status(200).send(file.buffer);
    } catch (error) {
      sendError(response, error);
    }
  },
);

admitCardRouter.post(
  "/:candidateId",
  async (request: Request<{ candidateId: string }>, response: Response) => {
    const { candidateId } = request.params;
    if (!uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "candidateId must be a valid UUID." });
      return;
    }
    if (!requireCandidateOrStaff(response, candidateId)) {
      return;
    }

    const body = (request.body ?? {}) as Record<string, unknown>;
    const priority =
      body.priority === true || request.query.priority === "true";
    const forceReissue = body.forceReissue === true;

    try {
      const result = await issueAdmitCard(candidateId, {
        priority,
        forceReissue,
        traceId: response.locals.traceId as string | undefined,
      });
      response.status(result.created ? 201 : 200).json(result.admitCard);
    } catch (error) {
      sendError(response, error);
    }
  },
);

admitCardRouter.get(
  "/:candidateId",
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
      const admitCard = await getAdmitCard(candidateId);
      if (!admitCard) {
        response.status(404).json({ error: "Current admit card not found." });
        return;
      }
      response.status(200).json(admitCard);
    } catch (error) {
      sendError(response, error);
    }
  },
);
