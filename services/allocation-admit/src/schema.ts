import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  json,
  jsonb,
  pgTable,
  text,
  time,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export type DistrictPreference = {
  districtId: string;
  rank: number;
};

export const exams = pgTable("exams", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  examDate: date("exam_date", { mode: "string" }).notNull(),
  status: text("status").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const shifts = pgTable(
  "shifts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id")
      .notNull()
      .references(() => exams.id),
    shiftNumber: integer("shift_number").notNull(),
    shiftDate: date("shift_date", { mode: "string" }),
    startTime: time("start_time").notNull(),
    endTime: time("end_time").notNull(),
  },
  (table) => [
    unique("shifts_exam_id_shift_number_unique").on(
      table.examId,
      table.shiftNumber,
    ),
  ],
);

export const districts = pgTable("districts", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull().unique(),
});

export const centres = pgTable("centres", {
  id: uuid("id").defaultRandom().primaryKey(),
  districtId: uuid("district_id")
    .notNull()
    .references(() => districts.id),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  address: text("address").notNull(),
  groundFloorAvailable: boolean("ground_floor_available")
    .notNull()
    .default(false),
  scribeAvailable: boolean("scribe_available").notNull().default(false),
});

export const centreCapacity = pgTable(
  "centre_capacity",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    centreId: uuid("centre_id")
      .notNull()
      .references(() => centres.id),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => shifts.id),
    seatCount: integer("seat_count").notNull(),
    allocatedCount: integer("allocated_count").notNull().default(0),
  },
  (table) => [
    unique("centre_capacity_centre_id_shift_id_unique").on(
      table.centreId,
      table.shiftId,
    ),
    check(
      "centre_capacity_counts_check",
      sql`${table.seatCount} >= 0 AND ${table.allocatedCount} >= 0 AND ${table.allocatedCount} <= ${table.seatCount}`,
    ),
  ],
);

export const candidateProjections = pgTable("candidate_projections", {
  candidateId: uuid("candidate_id").primaryKey(),
  applicationId: uuid("application_id").notNull().unique(),
  applicantId: integer("applicant_id"),
  applicationNumber: text("application_number"),
  fullName: text("full_name").notNull(),
  dateOfBirth: date("date_of_birth", { mode: "string" }).notNull(),
  status: text("status").notNull(),
  paymentConfirmed: boolean("payment_confirmed").notNull().default(false),
  accessibilityNeeds: text("accessibility_needs").notNull(),
  preferences: json("preferences")
    .$type<DistrictPreference[]>()
    .notNull(),
  photoObjectKey: text("photo_object_key"),
  applicationTime: timestamp("application_time", { withTimezone: true })
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const allocationRuns = pgTable(
  "allocation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id")
      .notNull()
      .references(() => exams.id),
    status: text("status").notNull().default("running"),
    totalCandidates: integer("total_candidates").notNull().default(0),
    allocatedCandidates: integer("allocated_candidates").notNull().default(0),
    unallocatedCandidates: integer("unallocated_candidates").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "allocation_runs_status_check",
      sql`${table.status} IN ('running', 'completed', 'failed')`,
    ),
    check(
      "allocation_runs_counts_check",
      sql`${table.totalCandidates} >= 0 AND ${table.allocatedCandidates} >= 0 AND ${table.unallocatedCandidates} >= 0 AND ${table.allocatedCandidates} + ${table.unallocatedCandidates} <= ${table.totalCandidates}`,
    ),
  ],
);

export const seatAllocations = pgTable(
  "seat_allocations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    allocationRunId: uuid("allocation_run_id").notNull(),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidateProjections.candidateId),
    centreId: uuid("centre_id")
      .notNull()
      .references(() => centres.id),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => shifts.id),
    isCurrent: boolean("is_current").notNull().default(true),
    allocatedAt: timestamp("allocated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
  },
  (table) => [
    unique("seat_allocations_run_candidate_unique").on(
      table.allocationRunId,
      table.candidateId,
    ),
    uniqueIndex("seat_allocation_one_current_per_candidate")
      .on(table.candidateId)
      .where(sql`${table.isCurrent} = true`),
  ],
);

export const admitCardRuns = pgTable(
  "admit_card_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id")
      .notNull()
      .references(() => exams.id),
    runType: text("run_type").notNull().default("bulk"),
    status: text("status").notNull().default("running"),
    totalCards: integer("total_cards").notNull().default(0),
    generatedCards: integer("generated_cards").notNull().default(0),
    failedCards: integer("failed_cards").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check(
      "admit_card_runs_type_check",
      sql`${table.runType} IN ('bulk', 'priority')`,
    ),
    check(
      "admit_card_runs_status_check",
      sql`${table.status} IN ('running', 'completed', 'failed')`,
    ),
  ],
);

export const admitCards = pgTable(
  "admit_cards",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    runId: uuid("run_id").references(() => admitCardRuns.id),
    candidateId: uuid("candidate_id")
      .notNull()
      .references(() => candidateProjections.candidateId),
    allocationId: uuid("allocation_id")
      .notNull()
      .references(() => seatAllocations.id),
    examId: uuid("exam_id")
      .notNull()
      .references(() => exams.id),
    examName: text("exam_name").notNull(),
    examDate: date("exam_date", { mode: "string" }).notNull(),
    centreId: uuid("centre_id")
      .notNull()
      .references(() => centres.id),
    centreName: text("centre_name").notNull(),
    centreCode: text("centre_code").notNull(),
    centreAddress: text("centre_address").notNull(),
    shiftId: uuid("shift_id")
      .notNull()
      .references(() => shifts.id),
    shiftNumber: integer("shift_number").notNull(),
    shiftStartTime: time("shift_start_time").notNull(),
    shiftEndTime: time("shift_end_time").notNull(),
    version: integer("version").notNull().default(1),
    generationStatus: text("generation_status").notNull().default("pending"),
    pdfObjectKey: text("pdf_object_key"),
    pdfSha256: text("pdf_sha256"),
    failureReason: text("failure_reason"),
    verificationToken: text("verification_token").notNull().unique(),
    issuedAt: timestamp("issued_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    generatedAt: timestamp("generated_at", { withTimezone: true }),
    isCurrent: boolean("is_current").notNull().default(true),
    replacedAt: timestamp("replaced_at", { withTimezone: true }),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("admit_cards_one_active_per_candidate")
      .on(table.candidateId)
      .where(sql`${table.isCurrent} = true`),
    unique("admit_cards_candidate_version_unique").on(
      table.candidateId,
      table.version,
    ),
    check(
      "admit_cards_generation_status_check",
      sql`${table.generationStatus} IN ('pending', 'ready', 'failed', 'withdrawn')`,
    ),
  ],
);

export const outboxEvents = pgTable(
  "outbox_events",
  {
    eventId: uuid("event_id").primaryKey(),
    eventType: text("event_type").notNull(),
    traceId: uuid("trace_id").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    event: jsonb("event").$type<Record<string, unknown>>().notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("outbox_events_unpublished_index")
      .on(table.occurredAt)
      .where(sql`${table.publishedAt} IS NULL`),
  ],
);

export const inboxEvents = pgTable("inbox_events", {
  eventId: uuid("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  traceId: uuid("trace_id").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
