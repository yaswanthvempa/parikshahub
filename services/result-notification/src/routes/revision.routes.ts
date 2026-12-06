import { Router, type Request, type Response } from "express";
import { requireStaff } from "../auth";
import { ResultServiceError } from "../errors";
import {
  createResultRevision,
  getResultRevision,
  listResultRevisions,
  publishResultRevision,
  type ResultRevisionInput,
} from "../services/revision.service";
import {
  assertRevisionMatchesManifest,
  getScoredResultManifest,
} from "../services/manifest.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function parseRevisionInput(value: unknown): ResultRevisionInput | null {
  if (!isRecord(value)) {
    return null;
  }

  const {
    examId,
    reason,
    normalizationVersion,
    scheduledAt,
    shifts,
  } = value;
  if (
    typeof examId !== "string" ||
    !uuidPattern.test(examId) ||
    typeof reason !== "string" ||
    reason.trim().length === 0 ||
    reason.trim().length > 1000 ||
    typeof normalizationVersion !== "number" ||
    !Number.isSafeInteger(normalizationVersion) ||
    normalizationVersion < 1 ||
    (scheduledAt !== undefined &&
      scheduledAt !== null &&
      (typeof scheduledAt !== "string" ||
        Number.isNaN(Date.parse(scheduledAt)))) ||
    !Array.isArray(shifts) ||
    shifts.length === 0
  ) {
    return null;
  }

  const parsedShifts: ResultRevisionInput["shifts"] = [];
  const seenShifts = new Set<string>();
  const seenCandidates = new Set<string>();
  const seenSheets = new Set<string>();

  for (const shift of shifts) {
    if (
      !isRecord(shift) ||
      typeof shift.shiftId !== "string" ||
      !uuidPattern.test(shift.shiftId) ||
      seenShifts.has(shift.shiftId) ||
      typeof shift.answerKeyVersion !== "number" ||
      !Number.isSafeInteger(shift.answerKeyVersion) ||
      shift.answerKeyVersion < 1 ||
      !Array.isArray(shift.candidates) ||
      shift.candidates.length === 0
    ) {
      return null;
    }

    seenShifts.add(shift.shiftId);
    const candidates: ResultRevisionInput["shifts"][number]["candidates"] = [];
    for (const candidate of shift.candidates) {
      if (
        !isRecord(candidate) ||
        typeof candidate.candidateId !== "string" ||
        !uuidPattern.test(candidate.candidateId) ||
        seenCandidates.has(candidate.candidateId) ||
        typeof candidate.sheetId !== "string" ||
        !uuidPattern.test(candidate.sheetId) ||
        seenSheets.has(candidate.sheetId) ||
        typeof candidate.mobile !== "string" ||
        !/^\+?[1-9]\d{9,14}$/.test(candidate.mobile.trim()) ||
        !isDateOnly(candidate.dateOfBirth)
      ) {
        return null;
      }

      seenCandidates.add(candidate.candidateId);
      seenSheets.add(candidate.sheetId);
      candidates.push({
        candidateId: candidate.candidateId,
        sheetId: candidate.sheetId,
        mobile: candidate.mobile.trim(),
        dateOfBirth: candidate.dateOfBirth,
      });
    }
    parsedShifts.push({
      shiftId: shift.shiftId,
      answerKeyVersion: shift.answerKeyVersion,
      candidates,
    });
  }

  return {
    examId,
    reason: reason.trim(),
    normalizationVersion,
    scheduledAt:
      typeof scheduledAt === "string" ? new Date(scheduledAt) : null,
    shifts: parsedShifts,
  };
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof ResultServiceError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }
  console.error("Result revision request failed:", error);
  response.status(500).json({ error: "An unexpected result-service error occurred." });
}

export const revisionRouter = Router();

revisionRouter.get("/manifest", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const examId = request.query.examId;
  if (typeof examId !== "string" || !uuidPattern.test(examId)) {
    response.status(400).json({ error: "examId must be a valid UUID." });
    return;
  }
  try {
    const manifest = await getScoredResultManifest(
      examId,
      request.get("authorization"),
    );
    if (!manifest.complete) {
      response.status(409).json({
        error: `Manifest is incomplete: ${manifest.scoredCandidates}/${manifest.expectedCandidates} allocated candidates have final-key scores.`,
        ...manifest,
      });
      return;
    }
    response.status(200).json(manifest);
  } catch (error) {
    sendError(response, error);
  }
});

revisionRouter.get("/", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ revisions: await listResultRevisions() });
  } catch (error) {
    sendError(response, error);
  }
});

revisionRouter.post("/", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const input = parseRevisionInput(request.body as unknown);
  if (!input) {
    response.status(400).json({
      error:
        "Provide valid exam, reason, normalization version, final shift key versions, and candidate sheet manifest.",
    });
    return;
  }

  try {
    const manifest = await getScoredResultManifest(
      input.examId,
      request.get("authorization"),
    );
    assertRevisionMatchesManifest(input, manifest);
    response.status(201).json(await createResultRevision(input));
  } catch (error) {
    sendError(response, error);
  }
});

revisionRouter.get(
  "/:revisionId",
  async (request: Request<{ revisionId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { revisionId } = request.params;
    if (!uuidPattern.test(revisionId)) {
      response.status(400).json({ error: "revisionId must be a valid UUID." });
      return;
    }

    try {
      const revision = await getResultRevision(revisionId);
      if (!revision) {
        response.status(404).json({ error: "Result revision not found." });
        return;
      }
      response.status(200).json(revision);
    } catch (error) {
      sendError(response, error);
    }
  },
);

revisionRouter.post(
  "/:revisionId/publish",
  async (request: Request<{ revisionId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { revisionId } = request.params;
    if (!uuidPattern.test(revisionId)) {
      response.status(400).json({ error: "revisionId must be a valid UUID." });
      return;
    }

    try {
      response
        .status(200)
        .json(await publishResultRevision(revisionId, response.locals.traceId));
    } catch (error) {
      sendError(response, error);
    }
  },
);
