import { Router, type Request, type Response } from "express";
import { requireCandidateOrStaff, requireStaff } from "../auth";
import { ResultServiceError } from "../errors";
import {
  getCandidateResultForRevision,
  getCandidateRevisionExplanations,
  getLatestCandidateResults,
  getPublishedMeritList,
} from "../services/result-query.service";
import { listRawScoringResults } from "../services/revision.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sendError(response: Response, error: unknown): void {
  if (error instanceof ResultServiceError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("Result lookup failed:", error);
  response.status(500).json({ error: "An unexpected result-service error occurred." });
}

export const resultRouter = Router();

resultRouter.get("/raw-scores", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ rawScores: await listRawScoringResults() });
  } catch (error) {
    sendError(response, error);
  }
});

resultRouter.get(
  "/candidates/:candidateId",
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
        results: await getLatestCandidateResults(candidateId),
      });
    } catch (error) {
      sendError(response, error);
    }
  },
);

resultRouter.get(
  "/exams/:examId/revisions/:revisionNumber/candidates/:candidateId",
  async (
    request: Request<{
      examId: string;
      revisionNumber: string;
      candidateId: string;
    }>,
    response: Response,
  ) => {
    const { examId, revisionNumber: revisionText, candidateId } = request.params;
    const revisionNumber = Number(revisionText);
    if (
      !uuidPattern.test(examId) ||
      !uuidPattern.test(candidateId) ||
      !/^[1-9]\d*$/.test(revisionText) ||
      !Number.isSafeInteger(revisionNumber)
    ) {
      response.status(400).json({ error: "Result identifiers are invalid." });
      return;
    }
    if (!requireCandidateOrStaff(response, candidateId)) {
      return;
    }

    try {
      const result = await getCandidateResultForRevision({
        examId,
        candidateId,
        revisionNumber,
      });
      if (!result) {
        response.status(404).json({ error: "Published candidate result not found." });
        return;
      }
      response.status(200).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

resultRouter.get(
  "/exams/:examId/candidates/:candidateId/revisions",
  async (
    request: Request<{ examId: string; candidateId: string }>,
    response: Response,
  ) => {
    const { examId, candidateId } = request.params;
    if (!uuidPattern.test(examId) || !uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "examId and candidateId must be valid UUIDs." });
      return;
    }
    if (!requireCandidateOrStaff(response, candidateId)) {
      return;
    }

    try {
      const revisions = await getCandidateRevisionExplanations({
        examId,
        candidateId,
      });
      response.status(200).json({ revisions });
    } catch (error) {
      sendError(response, error);
    }
  },
);

resultRouter.get(
  "/exams/:examId/revisions/:revisionNumber/merit-list",
  async (
    request: Request<{ examId: string; revisionNumber: string }>,
    response: Response,
  ) => {
    const { examId, revisionNumber: revisionText } = request.params;
    const revisionNumber = Number(revisionText);
    if (
      !uuidPattern.test(examId) ||
      !/^[1-9]\d*$/.test(revisionText) ||
      !Number.isSafeInteger(revisionNumber)
    ) {
      response.status(400).json({ error: "Result identifiers are invalid." });
      return;
    }

    try {
      const meritList = await getPublishedMeritList({ examId, revisionNumber });
      if (meritList.length === 0) {
        response.status(404).json({ error: "Published merit list not found." });
        return;
      }
      response.status(200).json({ results: meritList });
    } catch (error) {
      sendError(response, error);
    }
  },
);
