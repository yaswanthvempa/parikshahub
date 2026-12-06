import { ResultServiceError } from "../errors";
import {
  listRawScoringResultsForExam,
  type ResultRevisionInput,
} from "./revision.service";

type RawScore = Awaited<ReturnType<typeof listRawScoringResultsForExam>>[number];

type ManifestSources = {
  examIds: string[];
  shifts: Array<{ id: string; examId: string }>;
  projections: Array<{
    candidateId: string;
    applicantId: number | null;
    dateOfBirth: string;
  }>;
  allocations: Array<{ id: string; candidateId: string; shiftId: string }>;
  applicants: Array<{
    candidateId: string;
    mobile: string;
    dateOfBirth: string;
  }>;
  answerKeys: Array<{
    examId: string;
    shiftId: string;
    version: number;
    questionCount: number;
  }>;
  sheets: Array<{
    sheetId: string;
    candidateId: string;
    allocationId: string;
    examId: string;
    shiftId: string;
    answerKeyVersion: number;
    uploadStatus: string;
  }>;
  rawScores: RawScore[];
};

type ManifestCandidate =
  ResultRevisionInput["shifts"][number]["candidates"][number] & {
    scoring: {
      rawScoringResultId: string;
      correctCount: number;
      wrongCount: number;
      blankCount: number;
      droppedCount: number;
      rawMarks: number;
      scoredAt: Date;
    };
  };

export type ScoredResultManifest = {
  examId: string;
  complete: boolean;
  expectedCandidates: number;
  scoredCandidates: number;
  missing: Array<{ candidateId: string; shiftId: string; reason: string }>;
  shifts: Array<{
    shiftId: string;
    answerKeyVersion: number;
    candidates: ManifestCandidate[];
  }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(
  value: unknown,
  field: string,
  service: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ResultServiceError(
      `${service} returned an invalid ${field} in the revision manifest data.`,
      502,
    );
  }
  return value;
}

function requireNumber(
  value: unknown,
  field: string,
  service: string,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ResultServiceError(
      `${service} returned an invalid ${field} in the revision manifest data.`,
      502,
    );
  }
  return value;
}

function arrayField(
  value: unknown,
  property: string,
  service: string,
): Record<string, unknown>[] {
  if (!isRecord(value) || !Array.isArray(value[property])) {
    throw new ResultServiceError(
      `${service} returned an invalid response for the revision manifest.`,
      502,
    );
  }
  const rows = value[property];
  if (!rows.every(isRecord)) {
    throw new ResultServiceError(
      `${service} returned malformed rows for the revision manifest.`,
      502,
    );
  }
  return rows;
}

async function getServiceJson(
  service: "allocation" | "application" | "scanning",
  path: string,
  authorization?: string,
  allowNotFound = false,
): Promise<unknown | null> {
  const defaults = {
    allocation: "http://localhost:3000",
    application: "http://localhost:3004",
    scanning: "http://localhost:3001",
  };
  const envNames = {
    allocation: "ALLOCATION_SERVICE_URL",
    application: "APPLICATION_SERVICE_URL",
    scanning: "SCANNING_SERVICE_URL",
  };
  const baseUrl = (process.env[envNames[service]] ?? defaults[service]).replace(
    /\/+$/,
    "",
  );

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      headers: authorization ? { authorization } : {},
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    throw new ResultServiceError(
      `${service} service could not be reached while building the result manifest: ${
        error instanceof Error ? error.message : "request failed"
      }`,
      503,
    );
  }

  if (allowNotFound && response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new ResultServiceError(
      `${service} service returned HTTP ${response.status} while building the result manifest.`,
      503,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new ResultServiceError(
      `${service} service returned invalid JSON while building the result manifest.`,
      502,
    );
  }
}

function parseManifestSources(input: {
  reference: unknown;
  candidates: unknown;
  applicants: unknown;
  answerKeys: unknown;
  sheets: unknown;
  allocations: Array<unknown | null>;
  rawScores: RawScore[];
}): ManifestSources {
  const exams = arrayField(input.reference, "exams", "Allocation");
  const shifts = arrayField(input.reference, "shifts", "Allocation").map(
    (row) => ({
      id: requireString(row.id, "shift ID", "Allocation"),
      examId: requireString(row.examId, "exam ID", "Allocation"),
    }),
  );
  const projections = arrayField(input.candidates, "candidates", "Allocation").map(
    (row) => ({
      candidateId: requireString(row.candidateId, "candidate ID", "Allocation"),
      applicantId:
        typeof row.applicantId === "number" ? row.applicantId : null,
      dateOfBirth: requireString(row.dateOfBirth, "date of birth", "Allocation"),
    }),
  );
  const allocations = input.allocations.flatMap((value) => {
    if (value === null) {
      return [];
    }
    if (!isRecord(value) || !isRecord(value.allocation)) {
      throw new ResultServiceError(
        "Allocation service returned an invalid current allocation.",
        502,
      );
    }
    return [{
      id: requireString(value.allocation.id, "allocation ID", "Allocation"),
      candidateId: requireString(
        value.allocation.candidateId,
        "candidate ID",
        "Allocation",
      ),
      shiftId: requireString(value.allocation.shiftId, "shift ID", "Allocation"),
    }];
  });
  const applicants = arrayField(input.applicants, "applicants", "Application").map(
    (row) => ({
      candidateId: requireString(row.candidateId, "candidate ID", "Application"),
      mobile: requireString(row.mobile, "mobile number", "Application"),
      dateOfBirth: requireString(row.dateOfBirth, "date of birth", "Application"),
    }),
  );
  const answerKeys = arrayField(input.answerKeys, "answerKeys", "Scanning").map(
    (row) => ({
      examId: requireString(row.examId, "exam ID", "Scanning"),
      shiftId: requireString(row.shiftId, "shift ID", "Scanning"),
      version: requireNumber(row.version, "answer-key version", "Scanning"),
      questionCount: requireNumber(row.questionCount, "question count", "Scanning"),
    }),
  );
  const sheets = arrayField(input.sheets, "sheets", "Scanning").map((row) => ({
    sheetId: requireString(row.sheetId, "sheet ID", "Scanning"),
    candidateId: requireString(row.candidateId, "candidate ID", "Scanning"),
    allocationId: requireString(row.allocationId, "allocation ID", "Scanning"),
    examId: requireString(row.examId, "exam ID", "Scanning"),
    shiftId: requireString(row.shiftId, "shift ID", "Scanning"),
    answerKeyVersion: requireNumber(
      row.answerKeyVersion,
      "answer-key version",
      "Scanning",
    ),
    uploadStatus: requireString(row.uploadStatus, "upload status", "Scanning"),
  }));
  for (const [service, rows] of [
    ["Allocation", projections],
    ["Application", applicants],
    ["Scanning sheets", sheets],
  ] as const) {
    if (rows.length >= 200) {
      throw new ResultServiceError(
        `${service} returned its 200-row limit; a complete result manifest cannot be verified.`,
        409,
      );
    }
  }
  if (answerKeys.length >= 100) {
    throw new ResultServiceError(
      "Scanning returned its 100-key limit; final answer-key versions cannot be verified.",
      409,
    );
  }

  return {
    examIds: exams.map((row) => requireString(row.id, "exam ID", "Allocation")),
    shifts,
    projections,
    allocations,
    applicants,
    answerKeys,
    sheets,
    rawScores: input.rawScores,
  };
}

export function buildScoredResultManifest(
  examId: string,
  sources: ManifestSources,
): ScoredResultManifest {
  if (!sources.examIds.includes(examId)) {
    throw new ResultServiceError("Exam was not found in allocation data.", 404);
  }
  const examShiftIds = new Set(
    sources.shifts
      .filter((shift) => shift.examId === examId)
      .map((shift) => shift.id),
  );
  const projectionsById = new Map(
    sources.projections.map((projection) => [projection.candidateId, projection]),
  );
  const allocatedCandidates = sources.allocations.filter((allocation) =>
    examShiftIds.has(allocation.shiftId),
  );
  if (allocatedCandidates.length === 0) {
    throw new ResultServiceError(
      "No current allocated candidates were found for this exam.",
      409,
    );
  }

  const applicantsById = new Map(
    sources.applicants.map((applicant) => [applicant.candidateId, applicant]),
  );
  const finalKeysByShift = new Map<
    string,
    { version: number; questionCount: number }
  >();
  for (const key of sources.answerKeys.filter((item) => item.examId === examId)) {
    const current = finalKeysByShift.get(key.shiftId);
    if (!current || key.version > current.version) {
      finalKeysByShift.set(key.shiftId, {
        version: key.version,
        questionCount: key.questionCount,
      });
    }
  }

  const groupedCandidates = new Map<string, ManifestCandidate[]>();
  const missing: ScoredResultManifest["missing"] = [];
  let scoredCandidates = 0;

  for (const allocation of allocatedCandidates) {
    const projection = projectionsById.get(allocation.candidateId);
    const applicant = applicantsById.get(allocation.candidateId);
    const finalKey = finalKeysByShift.get(allocation.shiftId);
    const candidates = groupedCandidates.get(allocation.shiftId) ?? [];
    groupedCandidates.set(allocation.shiftId, candidates);

    if (!projection || !applicant) {
      missing.push({
        candidateId: allocation.candidateId,
        shiftId: allocation.shiftId,
        reason: "candidate-profile-missing",
      });
      continue;
    }
    if (
      projection.applicantId === null ||
      projection.dateOfBirth !== applicant.dateOfBirth ||
      !/^\+?[1-9]\d{9,14}$/.test(applicant.mobile)
    ) {
      missing.push({
        candidateId: allocation.candidateId,
        shiftId: allocation.shiftId,
        reason: "candidate-profile-incomplete",
      });
      continue;
    }
    if (!finalKey || finalKey.questionCount !== 150) {
      missing.push({
        candidateId: allocation.candidateId,
        shiftId: allocation.shiftId,
        reason: "final-answer-key-incomplete",
      });
      continue;
    }

    const sheet = sources.sheets.find(
      (row) =>
        row.candidateId === allocation.candidateId &&
        row.allocationId === allocation.id &&
        row.examId === examId &&
        row.shiftId === allocation.shiftId &&
        row.answerKeyVersion === finalKey.version,
    );
    if (!sheet || sheet.uploadStatus !== "processed") {
      missing.push({
        candidateId: allocation.candidateId,
        shiftId: allocation.shiftId,
        reason: sheet ? `sheet-${sheet.uploadStatus}` : "final-key-sheet-missing",
      });
      continue;
    }

    const score = sources.rawScores.find(
      (row) =>
        row.sheetId === sheet.sheetId &&
        row.candidateId === allocation.candidateId &&
        row.examId === examId &&
        row.shiftId === allocation.shiftId &&
        row.answerKeyVersion === finalKey.version,
    );
    if (!score) {
      missing.push({
        candidateId: allocation.candidateId,
        shiftId: allocation.shiftId,
        reason: "final-key-score-not-persisted",
      });
      continue;
    }

    candidates.push({
      candidateId: allocation.candidateId,
      sheetId: sheet.sheetId,
      mobile: applicant.mobile,
      dateOfBirth: applicant.dateOfBirth,
      scoring: {
        rawScoringResultId: score.id,
        correctCount: score.correctCount,
        wrongCount: score.wrongCount,
        blankCount: score.blankCount,
        droppedCount: score.droppedCount,
        rawMarks: score.rawMarks,
        scoredAt: score.scoredAt,
      },
    });
    scoredCandidates += 1;
  }

  const shifts = [...groupedCandidates.entries()]
    .filter(([shiftId]) => {
      const key = finalKeysByShift.get(shiftId);
      return Boolean(key && key.questionCount === 150);
    })
    .map(([shiftId, candidates]) => ({
      shiftId,
      answerKeyVersion: finalKeysByShift.get(shiftId)!.version,
      candidates,
    }))
    .sort((left, right) => left.shiftId.localeCompare(right.shiftId));

  return {
    examId,
    complete: missing.length === 0 && scoredCandidates === allocatedCandidates.length,
    expectedCandidates: allocatedCandidates.length,
    scoredCandidates,
    missing,
    shifts,
  };
}

export async function getScoredResultManifest(
  examId: string,
  authorization?: string,
): Promise<ScoredResultManifest> {
  const [reference, candidates, applicants, answerKeys, sheets, rawScores] =
    await Promise.all([
      getServiceJson("allocation", "/api/allocations/reference", authorization),
      getServiceJson("allocation", "/api/allocations/candidates", authorization),
      getServiceJson("application", "/api/applicants", authorization),
      getServiceJson("scanning", "/api/answer-keys", authorization),
      getServiceJson("scanning", "/api/scans/sheets", authorization),
      listRawScoringResultsForExam(examId),
    ]);

  const projectionRows = arrayField(candidates, "candidates", "Allocation");
  if (projectionRows.length >= 200) {
    throw new ResultServiceError(
      "Allocation returned its 200-candidate limit; a complete result manifest cannot be verified.",
      409,
    );
  }
  const allocationResponses = await Promise.all(
    projectionRows.map((row) => {
      const candidateId = requireString(row.candidateId, "candidate ID", "Allocation");
      return getServiceJson(
        "allocation",
        `/api/allocations/${encodeURIComponent(candidateId)}`,
        authorization,
        true,
      );
    }),
  );
  const sources = parseManifestSources({
    reference,
    candidates,
    applicants,
    answerKeys,
    sheets,
    allocations: allocationResponses,
    rawScores,
  });
  return buildScoredResultManifest(examId, sources);
}

export function assertRevisionMatchesManifest(
  input: ResultRevisionInput,
  manifest: ScoredResultManifest,
): void {
  if (!manifest.complete) {
    throw new ResultServiceError(
      `Revision creation blocked: ${manifest.scoredCandidates}/${manifest.expectedCandidates} allocated candidates have final-key scores.`,
      409,
    );
  }
  if (input.shifts.length !== manifest.shifts.length) {
    throw new ResultServiceError(
      "Revision manifest is incomplete or outdated. Auto-populate it again from scored results.",
      409,
    );
  }

  const submittedShifts = new Map(input.shifts.map((shift) => [shift.shiftId, shift]));
  for (const expectedShift of manifest.shifts) {
    const submittedShift = submittedShifts.get(expectedShift.shiftId);
    if (
      !submittedShift ||
      submittedShift.answerKeyVersion !== expectedShift.answerKeyVersion ||
      submittedShift.candidates.length !== expectedShift.candidates.length
    ) {
      throw new ResultServiceError(
        "Revision manifest is incomplete or outdated. Auto-populate it again from scored results.",
        409,
      );
    }
    const submittedCandidates = new Map(
      submittedShift.candidates.map((candidate) => [
        candidate.candidateId,
        candidate,
      ]),
    );
    for (const expectedCandidate of expectedShift.candidates) {
      const submittedCandidate = submittedCandidates.get(
        expectedCandidate.candidateId,
      );
      if (
        !submittedCandidate ||
        submittedCandidate.sheetId !== expectedCandidate.sheetId ||
        submittedCandidate.mobile !== expectedCandidate.mobile ||
        submittedCandidate.dateOfBirth !== expectedCandidate.dateOfBirth
      ) {
        throw new ResultServiceError(
          "Revision manifest does not match the current scored candidates. Auto-populate it again.",
          409,
        );
      }
    }
  }
}
