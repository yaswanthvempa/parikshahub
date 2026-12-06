import { Router, type Request, type Response } from "express";
import { requireCandidateOrStaff, requireStaff } from "../auth";
import {
  AllocationServiceError,
  createCentreWithCapacity,
  createDistrict,
  createExamWithShifts,
  getAllocationHistory,
  getAllocationRun,
  getCandidateProjection,
  getCurrentAllocation,
  getReferenceData,
  listAllocationRuns,
  listCandidateProjections,
  reallocateCandidate,
  runAllocation,
  seedDemoInfrastructure,
  withdrawAllocation,
} from "../services/allocation.service";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendError(response: Response, error: unknown): void {
  if (error instanceof AllocationServiceError) {
    response.status(error.statusCode).json({ error: error.message });
    return;
  }

  console.error("Allocation API request failed:", error);
  response.status(500).json({ error: "An unexpected allocation error occurred." });
}

export const allocationRouter = Router();

allocationRouter.get("/reference", async (_request: Request, response: Response) => {
  try {
    response.status(200).json(await getReferenceData());
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.post("/seed-demo", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    const result = await seedDemoInfrastructure();
    response.status(result.seeded ? 201 : 200).json(result);
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.post("/exams", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body = request.body;
  if (
    !isRecord(body) ||
    typeof body.name !== "string" ||
    body.name.trim().length === 0 ||
    typeof body.examDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.examDate) ||
    !Array.isArray(body.shifts)
  ) {
    response.status(400).json({ error: "Provide valid exam name, examDate, and shifts." });
    return;
  }
  try {
    const created = await createExamWithShifts({
      name: body.name.trim(),
      examDate: body.examDate,
      shifts: body.shifts as Array<{
        shiftNumber: number;
        shiftDate?: string;
        startTime: string;
        endTime: string;
      }>,
    });
    response.status(201).json(created);
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.post("/districts", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body = request.body;
  if (!isRecord(body) || typeof body.name !== "string" || body.name.trim().length === 0) {
    response.status(400).json({ error: "District name is required." });
    return;
  }
  try {
    response.status(201).json(await createDistrict(body.name));
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.post("/centres", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  const body = request.body;
  if (
    !isRecord(body) ||
    typeof body.districtId !== "string" ||
    !uuidPattern.test(body.districtId) ||
    typeof body.code !== "string" ||
    typeof body.name !== "string" ||
    typeof body.address !== "string" ||
    !Array.isArray(body.shiftCapacities)
  ) {
    response.status(400).json({ error: "Provide valid districtId, code, name, address, and shiftCapacities." });
    return;
  }
  try {
    const created = await createCentreWithCapacity({
      districtId: body.districtId,
      code: body.code,
      name: body.name,
      address: body.address,
      groundFloorAvailable: body.groundFloorAvailable === true,
      scribeAvailable: body.scribeAvailable === true,
      shiftCapacities: body.shiftCapacities as Array<{ shiftId: string; seatCount: number }>,
    });
    response.status(201).json(created);
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.get("/runs", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ runs: await listAllocationRuns() });
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.get("/candidates", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }
  try {
    response.status(200).json({ candidates: await listCandidateProjections() });
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.get(
  "/candidates/:candidateId/projection",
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
      const projection = await getCandidateProjection(candidateId);
      if (!projection) {
        response.status(404).json({ error: "Candidate projection not found." });
        return;
      }
      response.status(200).json({ projection });
    } catch (error) {
      sendError(response, error);
    }
  },
);

allocationRouter.post("/run", async (request: Request, response: Response) => {
  if (!requireStaff(request, response)) {
    return;
  }

  const body: unknown = request.body;
  if (!isRecord(body)) {
    response.status(400).json({ error: "The request body must be a JSON object." });
    return;
  }

  const { examId, runId, candidateIds } = body;
  if (
    (examId !== undefined &&
      (typeof examId !== "string" || !uuidPattern.test(examId))) ||
    (runId !== undefined &&
      (typeof runId !== "string" || !uuidPattern.test(runId))) ||
    (candidateIds !== undefined &&
      (!Array.isArray(candidateIds) ||
        candidateIds.some((id) => typeof id !== "string" || !uuidPattern.test(id))))
  ) {
    response
      .status(400)
      .json({ error: "examId, runId, and candidateIds must be valid UUIDs when provided." });
    return;
  }

  try {
    const summary = await runAllocation({
      examId: typeof examId === "string" ? examId : undefined,
      runId: typeof runId === "string" ? runId : undefined,
      candidateIds: Array.isArray(candidateIds) ? (candidateIds as string[]) : undefined,
    });
    response.status(200).json(summary);
  } catch (error) {
    sendError(response, error);
  }
});

allocationRouter.get(
  "/run/:runId",
  async (request: Request<{ runId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }

    const { runId } = request.params;
    if (!uuidPattern.test(runId)) {
      response.status(400).json({ error: "runId must be a valid UUID." });
      return;
    }

    try {
      const summary = await getAllocationRun(runId);
      if (!summary) {
        response.status(404).json({ error: "Allocation run not found." });
        return;
      }
      response.status(200).json(summary);
    } catch (error) {
      sendError(response, error);
    }
  },
);

allocationRouter.get(
  "/:candidateId/history",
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
      response.status(200).json({ history: await getAllocationHistory(candidateId) });
    } catch (error) {
      sendError(response, error);
    }
  },
);

allocationRouter.post(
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

    const body = isRecord(request.body) ? request.body : {};
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "withdrawn";
    try {
      const result = await withdrawAllocation(
        candidateId,
        reason,
        response.locals.traceId as string | undefined,
      );
      response.status(200).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

allocationRouter.post(
  "/:candidateId/reallocate",
  async (request: Request<{ candidateId: string }>, response: Response) => {
    if (!requireStaff(request, response)) {
      return;
    }
    const { candidateId } = request.params;
    if (!uuidPattern.test(candidateId)) {
      response.status(400).json({ error: "candidateId must be a valid UUID." });
      return;
    }

    const body = isRecord(request.body) ? request.body : {};
    const excludeCentreId =
      typeof body.excludeCentreId === "string" && uuidPattern.test(body.excludeCentreId)
        ? body.excludeCentreId
        : undefined;
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : "reallocated";

    try {
      const result = await reallocateCandidate({
        candidateId,
        excludeCentreId,
        reason,
        traceId: response.locals.traceId as string | undefined,
      });
      response.status(200).json(result);
    } catch (error) {
      sendError(response, error);
    }
  },
);

allocationRouter.get(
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
      const allocation = await getCurrentAllocation(candidateId);
      if (!allocation) {
        response.status(404).json({ error: "Current allocation not found." });
        return;
      }
      response.status(200).json({ allocation });
    } catch (error) {
      sendError(response, error);
    }
  },
);
