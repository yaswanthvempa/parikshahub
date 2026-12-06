import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import {
  admitCards,
  allocationRuns,
  candidateProjections,
  centreCapacity,
  centres,
  districts,
  exams,
  outboxEvents,
  seatAllocations,
  shifts,
  type DistrictPreference,
} from "../schema";
import { db } from "../db";

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AllocationServiceError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "AllocationServiceError";
  }
}

export type AllocationRunSummary = {
  runId: string;
  examId: string;
  status: string;
  totalCandidates: number;
  allocatedCandidates: number;
  unallocatedCandidates: number;
  createdAt: Date;
  completedAt: Date | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePreferences(value: unknown): DistrictPreference[] {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new AllocationServiceError(
      "Each eligible candidate must have exactly three district preferences.",
      422,
    );
  }

  const preferences: DistrictPreference[] = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.districtId !== "string" ||
      !uuidPattern.test(item.districtId) ||
      typeof item.rank !== "number" ||
      !Number.isInteger(item.rank) ||
      item.rank < 1 ||
      item.rank > 3
    ) {
      throw new AllocationServiceError(
        "A candidate has an invalid district preference.",
        422,
      );
    }

    preferences.push({ districtId: item.districtId, rank: item.rank });
  }

  if (
    new Set(preferences.map((preference) => preference.rank)).size !== 3 ||
    new Set(preferences.map((preference) => preference.districtId)).size !== 3
  ) {
    throw new AllocationServiceError(
      "District preferences must have unique ranks and districts.",
      422,
    );
  }

  return preferences.sort((left, right) => left.rank - right.rank);
}

async function findExamId(): Promise<string> {
  const availableExams = await db
    .select({ id: exams.id })
    .from(exams)
    .orderBy(asc(exams.id))
    .limit(2);

  if (availableExams.length === 0) {
    throw new AllocationServiceError(
      "No exam is available for allocation.",
      404,
    );
  }

  if (availableExams.length > 1) {
    throw new AllocationServiceError(
      "examId is required when more than one exam exists.",
      400,
    );
  }

  return availableExams[0].id;
}

async function getRunSummary(runId: string): Promise<AllocationRunSummary | null> {
  const [run] = await db
    .select({
      runId: allocationRuns.id,
      examId: allocationRuns.examId,
      status: allocationRuns.status,
      totalCandidates: allocationRuns.totalCandidates,
      allocatedCandidates: allocationRuns.allocatedCandidates,
      unallocatedCandidates: allocationRuns.unallocatedCandidates,
      createdAt: allocationRuns.createdAt,
      completedAt: allocationRuns.completedAt,
    })
    .from(allocationRuns)
    .where(eq(allocationRuns.id, runId))
    .limit(1);

  return run ?? null;
}

async function claimRun(
  runId: string,
  examId: string,
): Promise<{ run: AllocationRunSummary; shouldProcess: boolean }> {
  const [inserted] = await db
    .insert(allocationRuns)
    .values({ id: runId, examId })
    .onConflictDoNothing()
    .returning({ id: allocationRuns.id });

  if (inserted) {
    const run = await getRunSummary(runId);
    if (!run) {
      throw new Error("The new allocation run could not be read.");
    }
    return { run, shouldProcess: true };
  }

  const existing = await getRunSummary(runId);
  if (!existing) {
    throw new Error("The allocation run could not be claimed.");
  }
  if (existing.examId !== examId) {
    throw new AllocationServiceError(
      "This runId is already associated with a different exam.",
      409,
    );
  }
  if (existing.status === "completed") {
    return { run: existing, shouldProcess: false };
  }
  if (existing.status === "running") {
    throw new AllocationServiceError(
      "This allocation run is already in progress.",
      409,
    );
  }

  const [restarted] = await db
    .update(allocationRuns)
    .set({
      status: "running",
      totalCandidates: 0,
      allocatedCandidates: 0,
      unallocatedCandidates: 0,
      completedAt: null,
    })
    .where(
      and(eq(allocationRuns.id, runId), eq(allocationRuns.status, "failed")),
    )
    .returning({ id: allocationRuns.id });

  if (restarted) {
    const run = await getRunSummary(runId);
    if (!run) {
      throw new Error("The restarted allocation run could not be read.");
    }
    return { run, shouldProcess: true };
  }

  throw new AllocationServiceError(
    "This allocation run is already in progress.",
    409,
  );
}

async function allocateCandidate(
  candidateId: string,
  examId: string,
  runId: string,
  excludeCentreId?: string,
): Promise<boolean> {
  return db.transaction(async (transaction) => {
    const [candidate] = await transaction
      .select({
        candidateId: candidateProjections.candidateId,
        status: candidateProjections.status,
        accessibilityNeeds: candidateProjections.accessibilityNeeds,
        preferences: candidateProjections.preferences,
      })
      .from(candidateProjections)
      .where(eq(candidateProjections.candidateId, candidateId))
      .for("update")
      .limit(1);

    if (!candidate || candidate.status !== "eligible") {
      return false;
    }

    const [currentAllocation] = await transaction
      .select({ id: seatAllocations.id })
      .from(seatAllocations)
      .where(
        and(
          eq(seatAllocations.candidateId, candidateId),
          eq(seatAllocations.isCurrent, true),
        ),
      )
      .limit(1);

    if (currentAllocation) {
      return true;
    }

    const needsGroundFloor =
      candidate.accessibilityNeeds === "ground_floor" ||
      candidate.accessibilityNeeds === "both";
    const needsScribe =
      candidate.accessibilityNeeds === "scribe" ||
      candidate.accessibilityNeeds === "both";

    const preferences = parsePreferences(candidate.preferences);
    for (const preference of preferences) {
      const whereConditions = [
        eq(centres.districtId, preference.districtId),
        eq(shifts.examId, examId),
        lt(centreCapacity.allocatedCount, centreCapacity.seatCount),
      ];
      if (excludeCentreId) {
        whereConditions.push(ne(centres.id, excludeCentreId));
      }
      if (needsGroundFloor) {
        whereConditions.push(eq(centres.groundFloorAvailable, true));
      }
      if (needsScribe) {
        whereConditions.push(eq(centres.scribeAvailable, true));
      }

      const options = await transaction
        .select({ capacityId: centreCapacity.id })
        .from(centreCapacity)
        .innerJoin(centres, eq(centres.id, centreCapacity.centreId))
        .innerJoin(shifts, eq(shifts.id, centreCapacity.shiftId))
        .where(and(...whereConditions))
        .orderBy(
          asc(centres.code),
          asc(shifts.shiftNumber),
          asc(centres.id),
          asc(shifts.id),
        );

      for (const option of options) {
        const [capacity] = await transaction
          .select()
          .from(centreCapacity)
          .where(eq(centreCapacity.id, option.capacityId))
          .for("update")
          .limit(1);

        if (!capacity || capacity.allocatedCount >= capacity.seatCount) {
          continue;
        }

        await transaction.insert(seatAllocations).values({
          allocationRunId: runId,
          candidateId,
          centreId: capacity.centreId,
          shiftId: capacity.shiftId,
          isCurrent: true,
        });

        await transaction
          .update(centreCapacity)
          .set({
            allocatedCount: sql`${centreCapacity.allocatedCount} + 1`,
          })
          .where(eq(centreCapacity.id, capacity.id));

        return true;
      }
    }

    return false;
  });
}

export async function runAllocation(input: {
  examId?: string;
  runId?: string;
  candidateIds?: string[];
}): Promise<AllocationRunSummary> {
  const runId = input.runId ?? randomUUID();
  const existingRun = input.runId ? await getRunSummary(runId) : null;
  const examId = input.examId ?? existingRun?.examId ?? (await findExamId());

  if (!uuidPattern.test(runId) || !uuidPattern.test(examId)) {
    throw new AllocationServiceError("examId and runId must be valid UUIDs.", 400);
  }

  const [exam] = await db
    .select({ id: exams.id })
    .from(exams)
    .where(eq(exams.id, examId))
    .limit(1);
  if (!exam) {
    throw new AllocationServiceError("The requested exam was not found.", 404);
  }

  const { run, shouldProcess } = await claimRun(runId, examId);
  if (!shouldProcess) {
    return run;
  }

  try {
    const candidateFilter =
      input.candidateIds && input.candidateIds.length > 0
        ? and(
            eq(candidateProjections.status, "eligible"),
            inArray(candidateProjections.candidateId, input.candidateIds),
          )
        : eq(candidateProjections.status, "eligible");
    const candidates = await db
      .select({ candidateId: candidateProjections.candidateId })
      .from(candidateProjections)
      .where(candidateFilter)
      .orderBy(
        asc(candidateProjections.applicationTime),
        asc(candidateProjections.candidateId),
      );

    let allocatedCandidates = 0;
    for (const candidate of candidates) {
      if (await allocateCandidate(candidate.candidateId, examId, runId)) {
        allocatedCandidates += 1;
      }
    }

    const [completedRun] = await db
      .update(allocationRuns)
      .set({
        status: "completed",
        totalCandidates: candidates.length,
        allocatedCandidates,
        unallocatedCandidates: candidates.length - allocatedCandidates,
        completedAt: new Date(),
      })
      .where(eq(allocationRuns.id, runId))
      .returning({
        runId: allocationRuns.id,
        examId: allocationRuns.examId,
        status: allocationRuns.status,
        totalCandidates: allocationRuns.totalCandidates,
        allocatedCandidates: allocationRuns.allocatedCandidates,
        unallocatedCandidates: allocationRuns.unallocatedCandidates,
        createdAt: allocationRuns.createdAt,
        completedAt: allocationRuns.completedAt,
      });

    if (!completedRun) {
      throw new Error("The allocation run could not be completed.");
    }
    return completedRun;
  } catch (error) {
    try {
      await db
        .update(allocationRuns)
        .set({ status: "failed", completedAt: new Date() })
        .where(eq(allocationRuns.id, runId));
    } catch (markError) {
      console.error("Could not mark the allocation run as failed:", markError);
    }
    throw error;
  }
}

export async function getCurrentAllocation(candidateId: string) {
  const [allocation] = await db
    .select({
      id: seatAllocations.id,
      candidateId: seatAllocations.candidateId,
      allocationRunId: seatAllocations.allocationRunId,
      centreId: seatAllocations.centreId,
      centreName: centres.name,
      centreCode: centres.code,
      centreAddress: centres.address,
      districtId: centres.districtId,
      districtName: districts.name,
      shiftId: seatAllocations.shiftId,
      shiftNumber: shifts.shiftNumber,
      startTime: shifts.startTime,
      endTime: shifts.endTime,
      examId: shifts.examId,
      allocatedAt: seatAllocations.allocatedAt,
    })
    .from(seatAllocations)
    .innerJoin(centres, eq(centres.id, seatAllocations.centreId))
    .innerJoin(districts, eq(districts.id, centres.districtId))
    .innerJoin(shifts, eq(shifts.id, seatAllocations.shiftId))
    .where(
      and(
        eq(seatAllocations.candidateId, candidateId),
        eq(seatAllocations.isCurrent, true),
      ),
    )
    .limit(1);

  return allocation ?? null;
}

export async function getAllocationRun(
  runId: string,
): Promise<AllocationRunSummary | null> {
  return getRunSummary(runId);
}

export async function getCandidateProjection(candidateId: string) {
  const [projection] = await db
    .select()
    .from(candidateProjections)
    .where(eq(candidateProjections.candidateId, candidateId))
    .limit(1);
  return projection ?? null;
}

export async function listCandidateProjections() {
  return db
    .select()
    .from(candidateProjections)
    .orderBy(desc(candidateProjections.createdAt))
    .limit(200);
}

export async function listAllocationRuns() {
  return db
    .select({
      runId: allocationRuns.id,
      examId: allocationRuns.examId,
      status: allocationRuns.status,
      totalCandidates: allocationRuns.totalCandidates,
      allocatedCandidates: allocationRuns.allocatedCandidates,
      unallocatedCandidates: allocationRuns.unallocatedCandidates,
      createdAt: allocationRuns.createdAt,
      completedAt: allocationRuns.completedAt,
    })
    .from(allocationRuns)
    .orderBy(desc(allocationRuns.createdAt))
    .limit(50);
}

export async function getReferenceData() {
  const examList = await db.select().from(exams).orderBy(asc(exams.createdAt));
  const shiftList = await db.select().from(shifts).orderBy(asc(shifts.shiftNumber));
  const districtList = await db.select().from(districts).orderBy(asc(districts.name));
  const centreList = await db
    .select({
      id: centres.id,
      districtId: centres.districtId,
      districtName: districts.name,
      code: centres.code,
      name: centres.name,
      address: centres.address,
      groundFloorAvailable: centres.groundFloorAvailable,
      scribeAvailable: centres.scribeAvailable,
    })
    .from(centres)
    .innerJoin(districts, eq(districts.id, centres.districtId))
    .orderBy(asc(centres.code));

  const capacities = await db
    .select({
      id: centreCapacity.id,
      centreId: centreCapacity.centreId,
      shiftId: centreCapacity.shiftId,
      seatCount: centreCapacity.seatCount,
      allocatedCount: centreCapacity.allocatedCount,
    })
    .from(centreCapacity);

  return {
    exams: examList,
    shifts: shiftList,
    districts: districtList,
    centres: centreList,
    capacities,
  };
}

export async function seedDemoInfrastructure() {
  return db.transaction(async (tx) => {
    const existingExams = await tx.select().from(exams).limit(1);
    if (existingExams.length > 0) {
      return { seeded: false, message: "Exam infrastructure already exists." };
    }

    const examId = "11111111-1111-4111-8111-111111111111";
    await tx.insert(exams).values({
      id: examId,
      name: "ParikshaHub Combined Recruitment Exam 2026",
      examDate: "2026-12-20",
      status: "active",
    });

    const shiftRows = [
      {
        id: "22222222-2222-4222-8222-222222222201",
        examId,
        shiftNumber: 1,
        startTime: "09:00",
        endTime: "11:30",
      },
      {
        id: "22222222-2222-4222-8222-222222222202",
        examId,
        shiftNumber: 2,
        startTime: "13:30",
        endTime: "16:00",
      },
      {
        id: "22222222-2222-4222-8222-222222222203",
        examId,
        shiftNumber: 3,
        startTime: "17:00",
        endTime: "19:30",
      },
    ];
    await tx.insert(shifts).values(shiftRows);

    const districtRows = [
      { id: "33333333-3333-4333-8333-333333333301", name: "Bengaluru Urban" },
      { id: "33333333-3333-4333-8333-333333333302", name: "Mysuru" },
      { id: "33333333-3333-4333-8333-333333333303", name: "Hubballi-Dharwad" },
      { id: "33333333-3333-4333-8333-333333333304", name: "Mangaluru" },
    ];
    await tx.insert(districts).values(districtRows);

    const centreRows = [
      {
        id: "44444444-4444-4444-8444-444444444401",
        districtId: districtRows[0].id,
        code: "BLR-01",
        name: "Bengaluru Central Engineering College",
        address: "MG Road, Bengaluru 560001",
        groundFloorAvailable: true,
        scribeAvailable: true,
      },
      {
        id: "44444444-4444-4444-8444-444444444402",
        districtId: districtRows[0].id,
        code: "BLR-02",
        name: "Yelahanka Institute of Technology",
        address: "NH-44 Yelahanka, Bengaluru 560064",
        groundFloorAvailable: false,
        scribeAvailable: false,
      },
      {
        id: "44444444-4444-4444-8444-444444444403",
        districtId: districtRows[1].id,
        code: "MYS-01",
        name: "Mysuru Government Science Centre",
        address: "Kuvempunagar, Mysuru 570023",
        groundFloorAvailable: true,
        scribeAvailable: true,
      },
      {
        id: "44444444-4444-4444-8444-444444444404",
        districtId: districtRows[2].id,
        code: "HUB-01",
        name: "Dharwad Vidyagiri Examination Hall",
        address: "Vidyagiri, Dharwad 580004",
        groundFloorAvailable: true,
        scribeAvailable: false,
      },
      {
        id: "44444444-4444-4444-8444-444444444405",
        districtId: districtRows[3].id,
        code: "MNG-01",
        name: "Mangaluru Coastal Polytechnic",
        address: "Bejai Main Road, Mangaluru 575004",
        groundFloorAvailable: true,
        scribeAvailable: true,
      },
    ];
    await tx.insert(centres).values(centreRows);

    const capValues = [];
    for (const centre of centreRows) {
      for (const shift of shiftRows) {
        capValues.push({
          centreId: centre.id,
          shiftId: shift.id,
          seatCount: 50,
          allocatedCount: 0,
        });
      }
    }
    await tx.insert(centreCapacity).values(capValues);

    return { seeded: true, examId, message: "Demo exam infrastructure seeded." };
  });
}

export async function getAllocationHistory(candidateId: string) {
  return db
    .select({
      id: seatAllocations.id,
      allocationRunId: seatAllocations.allocationRunId,
      centreId: seatAllocations.centreId,
      centreCode: centres.code,
      centreName: centres.name,
      districtId: centres.districtId,
      districtName: districts.name,
      shiftId: seatAllocations.shiftId,
      shiftNumber: shifts.shiftNumber,
      isCurrent: seatAllocations.isCurrent,
      allocatedAt: seatAllocations.allocatedAt,
      replacedAt: seatAllocations.replacedAt,
    })
    .from(seatAllocations)
    .innerJoin(centres, eq(centres.id, seatAllocations.centreId))
    .innerJoin(districts, eq(districts.id, centres.districtId))
    .innerJoin(shifts, eq(shifts.id, seatAllocations.shiftId))
    .where(eq(seatAllocations.candidateId, candidateId))
    .orderBy(desc(seatAllocations.allocatedAt));
}

async function invalidateCurrentCardInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  candidateId: string,
  reason: string,
  traceId: string,
  now: Date,
) {
  const withdrawnCards = await tx
    .update(admitCards)
    .set({
      isCurrent: false,
      replacedAt: now,
      withdrawnAt: now,
      generationStatus: "withdrawn",
    })
    .where(
      and(
        eq(admitCards.candidateId, candidateId),
        eq(admitCards.isCurrent, true),
      ),
    )
    .returning();

  for (const card of withdrawnCards) {
    const event = {
      eventId: randomUUID(),
      eventType: "admit-card.invalidated" as const,
      schemaVersion: 1 as const,
      traceId,
      aggregateId: card.id,
      occurredAt: now.toISOString(),
      payload: {
        admitCardId: card.id,
        candidateId: card.candidateId,
        allocationId: card.allocationId,
        version: card.version,
        reason,
      },
    };
    await tx.insert(outboxEvents).values({
      eventId: event.eventId,
      eventType: event.eventType,
      traceId,
      aggregateId: card.id,
      event,
      occurredAt: now,
    });
  }
}

export async function withdrawAllocation(
  candidateId: string,
  reason = "withdrawn",
  traceId: string = randomUUID(),
) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(seatAllocations)
      .where(
        and(
          eq(seatAllocations.candidateId, candidateId),
          eq(seatAllocations.isCurrent, true),
          isNull(seatAllocations.replacedAt),
        ),
      )
      .for("update")
      .limit(1);

    if (!current) {
      throw new AllocationServiceError("No current allocation found for candidate.", 404);
    }

    const now = new Date();
    await tx
      .update(seatAllocations)
      .set({ isCurrent: false, replacedAt: now })
      .where(eq(seatAllocations.id, current.id));

    await tx
      .update(centreCapacity)
      .set({
        allocatedCount: sql`GREATEST(0, ${centreCapacity.allocatedCount} - 1)`,
      })
      .where(
        and(
          eq(centreCapacity.centreId, current.centreId),
          eq(centreCapacity.shiftId, current.shiftId),
        ),
      );

    await invalidateCurrentCardInTx(tx, candidateId, reason, traceId, now);
    return { withdrawnAllocationId: current.id, candidateId, withdrawnAt: now };
  });
}

export async function reallocateCandidate(input: {
  candidateId: string;
  excludeCentreId?: string;
  reason?: string;
  traceId?: string;
}) {
  const traceId = input.traceId ?? randomUUID();
  const previous = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        id: seatAllocations.id,
        centreId: seatAllocations.centreId,
        shiftId: seatAllocations.shiftId,
        examId: shifts.examId,
      })
      .from(seatAllocations)
      .innerJoin(shifts, eq(shifts.id, seatAllocations.shiftId))
      .where(
        and(
          eq(seatAllocations.candidateId, input.candidateId),
          eq(seatAllocations.isCurrent, true),
          isNull(seatAllocations.replacedAt),
        ),
      )
      .for("update", { of: seatAllocations })
      .limit(1);

    if (!current) {
      return null;
    }

    const now = new Date();
    await tx
      .update(seatAllocations)
      .set({ isCurrent: false, replacedAt: now })
      .where(eq(seatAllocations.id, current.id));

    await tx
      .update(centreCapacity)
      .set({
        allocatedCount: sql`GREATEST(0, ${centreCapacity.allocatedCount} - 1)`,
      })
      .where(
        and(
          eq(centreCapacity.centreId, current.centreId),
          eq(centreCapacity.shiftId, current.shiftId),
        ),
      );

    await invalidateCurrentCardInTx(
      tx,
      input.candidateId,
      input.reason ?? "reallocated",
      traceId,
      now,
    );

    return current;
  });

  const examId = previous?.examId ?? (await findExamId());
  const runId = randomUUID();
  await db.insert(allocationRuns).values({
    id: runId,
    examId,
    status: "running",
    totalCandidates: 1,
  });

  const allocated = await allocateCandidate(
    input.candidateId,
    examId,
    runId,
    input.excludeCentreId ?? previous?.centreId,
  );

  await db
    .update(allocationRuns)
    .set({
      status: "completed",
      allocatedCandidates: allocated ? 1 : 0,
      unallocatedCandidates: allocated ? 0 : 1,
      completedAt: new Date(),
    })
    .where(eq(allocationRuns.id, runId));

  return {
    previousAllocationId: previous?.id ?? null,
    reallocated: allocated,
    currentAllocation: allocated
      ? await getCurrentAllocation(input.candidateId)
      : null,
  };
}

export async function createExamWithShifts(input: {
  name: string;
  examDate: string;
  shifts: Array<{
    shiftNumber: number;
    shiftDate?: string;
    startTime: string;
    endTime: string;
  }>;
}) {
  return db.transaction(async (tx) => {
    const [exam] = await tx
      .insert(exams)
      .values({
        name: input.name,
        examDate: input.examDate,
        status: "active",
      })
      .returning();

    if (!exam) {
      throw new Error("Could not create exam.");
    }

    const createdShifts = input.shifts.length
      ? await tx
          .insert(shifts)
          .values(
            input.shifts.map((s) => ({
              examId: exam.id,
              shiftNumber: s.shiftNumber,
              shiftDate: s.shiftDate ?? input.examDate,
              startTime: s.startTime,
              endTime: s.endTime,
            })),
          )
          .returning()
      : [];

    return { exam, shifts: createdShifts };
  });
}

export async function createDistrict(name: string) {
  const [created] = await db
    .insert(districts)
    .values({ name: name.trim() })
    .onConflictDoNothing()
    .returning();
  if (!created) {
    throw new AllocationServiceError("District with this name already exists.", 409);
  }
  return created;
}

export async function createCentreWithCapacity(input: {
  districtId: string;
  code: string;
  name: string;
  address: string;
  groundFloorAvailable: boolean;
  scribeAvailable: boolean;
  shiftCapacities: Array<{ shiftId: string; seatCount: number }>;
}) {
  return db.transaction(async (tx) => {
    const [centre] = await tx
      .insert(centres)
      .values({
        districtId: input.districtId,
        code: input.code.trim(),
        name: input.name.trim(),
        address: input.address.trim(),
        groundFloorAvailable: input.groundFloorAvailable,
        scribeAvailable: input.scribeAvailable,
      })
      .returning();
    if (!centre) {
      throw new Error("Could not create centre.");
    }

    const capacities = input.shiftCapacities.length
      ? await tx
          .insert(centreCapacity)
          .values(
            input.shiftCapacities.map((c) => ({
              centreId: centre.id,
              shiftId: c.shiftId,
              seatCount: c.seatCount,
              allocatedCount: 0,
            })),
          )
          .returning()
      : [];

    return { centre, capacities };
  });
}
