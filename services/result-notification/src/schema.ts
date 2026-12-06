import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const normalizationVersions = pgTable(
  "normalization_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id").notNull(),
    version: integer("version").notNull(),
    formulaVersion: text("formula_version")
      .notNull()
      .default("shift-zscore-to-overall-v1"),
    standardDeviationMethod: text("standard_deviation_method")
      .notNull()
      .default("population"),
    zeroShiftStandardDeviationRule: text("zero_shift_standard_deviation_rule")
      .notNull()
      .default("overall_mean"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("normalization_versions_exam_version_unique").on(
      table.examId,
      table.version,
    ),
    check("normalization_versions_version_check", sql`${table.version} > 0`),
    check(
      "normalization_versions_formula_check",
      sql`${table.formulaVersion} = 'shift-zscore-to-overall-v1'`,
    ),
    check(
      "normalization_versions_stddev_method_check",
      sql`${table.standardDeviationMethod} = 'population'`,
    ),
    check(
      "normalization_versions_zero_stddev_rule_check",
      sql`${table.zeroShiftStandardDeviationRule} = 'overall_mean'`,
    ),
  ],
);

export const resultRevisions = pgTable(
  "result_revisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    examId: uuid("exam_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    normalizationVersionId: uuid("normalization_version_id")
      .notNull()
      .references(() => normalizationVersions.id),
    reason: text("reason").notNull(),
    status: text("status").notNull().default("collecting"),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    overallMean: numeric("overall_mean", {
      precision: 12,
      scale: 6,
      mode: "number",
    }),
    overallStandardDeviation: numeric("overall_standard_deviation", {
      precision: 12,
      scale: 6,
      mode: "number",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    unique("result_revisions_exam_revision_unique").on(
      table.examId,
      table.revisionNumber,
    ),
    check("result_revisions_revision_number_check", sql`${table.revisionNumber} > 0`),
    check(
      "result_revisions_reason_check",
      sql`length(trim(${table.reason})) > 0`,
    ),
    check(
      "result_revisions_status_check",
      sql`${table.status} IN ('collecting', 'ready', 'published')`,
    ),
    index("result_revisions_exam_status_index").on(
      table.examId,
      table.status,
      table.revisionNumber,
    ),
  ],
);

export const resultRevisionShifts = pgTable(
  "result_revision_shifts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    resultRevisionId: uuid("result_revision_id")
      .notNull()
      .references(() => resultRevisions.id),
    shiftId: uuid("shift_id").notNull(),
    answerKeyVersion: integer("answer_key_version").notNull(),
    expectedCandidateCount: integer("expected_candidate_count").notNull(),
    rawMean: numeric("raw_mean", { precision: 12, scale: 6, mode: "number" }),
    rawStandardDeviation: numeric("raw_standard_deviation", {
      precision: 12,
      scale: 6,
      mode: "number",
    }),
  },
  (table) => [
    unique("result_revision_shifts_revision_shift_unique").on(
      table.resultRevisionId,
      table.shiftId,
    ),
    check(
      "result_revision_shifts_answer_key_version_check",
      sql`${table.answerKeyVersion} > 0`,
    ),
    check(
      "result_revision_shifts_expected_count_check",
      sql`${table.expectedCandidateCount} > 0`,
    ),
    index("result_revision_shifts_shift_index").on(table.shiftId),
  ],
);

export const rawScoringResults = pgTable(
  "raw_scoring_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    sourceEventId: uuid("source_event_id").notNull().unique(),
    sheetId: uuid("sheet_id").notNull(),
    candidateId: uuid("candidate_id").notNull(),
    examId: uuid("exam_id").notNull(),
    shiftId: uuid("shift_id").notNull(),
    answerKeyVersion: integer("answer_key_version").notNull(),
    correctCount: integer("correct_count").notNull(),
    wrongCount: integer("wrong_count").notNull(),
    blankCount: integer("blank_count").notNull(),
    droppedCount: integer("dropped_count").notNull(),
    rawMarks: numeric("raw_marks", { precision: 8, scale: 2, mode: "number" })
      .notNull(),
    traceId: uuid("trace_id").notNull(),
    scoredAt: timestamp("scored_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("raw_scoring_results_sheet_key_version_unique").on(
      table.sheetId,
      table.answerKeyVersion,
    ),
    check(
      "raw_scoring_results_counts_check",
      sql`${table.correctCount} >= 0 AND ${table.wrongCount} >= 0 AND ${table.blankCount} >= 0 AND ${table.droppedCount} >= 0 AND ${table.correctCount} + ${table.wrongCount} + ${table.blankCount} + ${table.droppedCount} = 150`,
    ),
    check(
      "raw_scoring_results_answer_key_version_check",
      sql`${table.answerKeyVersion} > 0`,
    ),
    check(
      "raw_scoring_results_marks_check",
      sql`${table.rawMarks} >= -37.5 AND ${table.rawMarks} <= 150`,
    ),
    index("raw_scoring_results_exam_shift_index").on(
      table.examId,
      table.shiftId,
      table.answerKeyVersion,
    ),
  ],
);

export const resultRevisionCandidates = pgTable(
  "result_revision_candidates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    resultRevisionId: uuid("result_revision_id")
      .notNull()
      .references(() => resultRevisions.id),
    revisionShiftId: uuid("revision_shift_id")
      .notNull()
      .references(() => resultRevisionShifts.id),
    candidateId: uuid("candidate_id").notNull(),
    sheetId: uuid("sheet_id").notNull(),
    mobile: text("mobile"),
    dateOfBirth: date("date_of_birth", { mode: "string" }).notNull(),
    rawScoringResultId: uuid("raw_scoring_result_id").references(
      () => rawScoringResults.id,
    ),
  },
  (table) => [
    unique("result_revision_candidates_revision_candidate_unique").on(
      table.resultRevisionId,
      table.candidateId,
    ),
    unique("result_revision_candidates_revision_sheet_unique").on(
      table.resultRevisionId,
      table.sheetId,
    ),
    index("result_revision_candidates_pending_index")
      .on(table.resultRevisionId)
      .where(sql`${table.rawScoringResultId} IS NULL`),
  ],
);

export const normalizedResults = pgTable(
  "normalized_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    resultRevisionId: uuid("result_revision_id")
      .notNull()
      .references(() => resultRevisions.id),
    revisionCandidateId: uuid("revision_candidate_id")
      .notNull()
      .references(() => resultRevisionCandidates.id),
    rawScoringResultId: uuid("raw_scoring_result_id")
      .notNull()
      .references(() => rawScoringResults.id),
    normalizationVersionId: uuid("normalization_version_id")
      .notNull()
      .references(() => normalizationVersions.id),
    normalizedMarks: numeric("normalized_marks", {
      precision: 8,
      scale: 2,
      mode: "number",
    }).notNull(),
    meritRank: integer("merit_rank").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("normalized_results_revision_candidate_unique").on(
      table.resultRevisionId,
      table.revisionCandidateId,
    ),
    unique("normalized_results_revision_rank_unique").on(
      table.resultRevisionId,
      table.meritRank,
    ),
    uniqueIndex("normalized_results_raw_revision_unique").on(
      table.resultRevisionId,
      table.rawScoringResultId,
    ),
    check("normalized_results_merit_rank_check", sql`${table.meritRank} > 0`),
    index("normalized_results_rank_index").on(
      table.resultRevisionId,
      table.meritRank,
    ),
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

export const resultOutboxEvents = pgTable(
  "outbox_events",
  {
    eventId: uuid("event_id").primaryKey(),
    eventType: text("event_type").notNull(),
    traceId: uuid("trace_id").notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    event: jsonb("event").notNull().$type<Record<string, unknown>>(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
  },
  (table) => [
    index("outbox_events_pending_index")
      .on(table.occurredAt)
      .where(sql`${table.publishedAt} IS NULL`),
  ],
);

export const notificationRecords = pgTable(
  "notification_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    candidateId: uuid("candidate_id").notNull(),
    resultRevisionId: uuid("result_revision_id")
      .notNull()
      .references(() => resultRevisions.id),
    channel: text("channel", { enum: ["sms", "whatsapp"] }).notNull(),
    phoneNumber: text("phone_number").notNull(),
    status: text("status", {
      enum: ["queued", "sent", "delivered", "failed", "retrying"],
    }).notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    receiptDueAt: timestamp("receipt_due_at", { withTimezone: true }),
    willDeliver: boolean("will_deliver"),
    failureReason: text("failure_reason"),
    traceId: uuid("trace_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("notification_records_candidate_revision_channel_unique").on(
      table.candidateId,
      table.resultRevisionId,
      table.channel,
    ),
    check("notification_records_attempts_check", sql`${table.attempts} >= 0`),
    index("notification_records_due_index").on(
      table.status,
      table.nextAttemptAt,
      table.receiptDueAt,
    ),
  ],
);

export const notificationAttempts = pgTable(
  "notification_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    notificationId: uuid("notification_id")
      .notNull()
      .references(() => notificationRecords.id),
    attemptNumber: integer("attempt_number").notNull(),
    provider: text("provider", { enum: ["sms-simulator", "whatsapp-simulator"] })
      .notNull(),
    outcome: text("outcome", {
      enum: [
        "accepted",
        "silent_failure",
        "temporary_failure",
        "permanent_failure",
        "delivered",
      ],
    }).notNull(),
    willDeliver: boolean("will_deliver"),
    errorMessage: text("error_message"),
    attemptedAt: timestamp("attempted_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    receiptAt: timestamp("receipt_at", { withTimezone: true }),
  },
  (table) => [
    unique("notification_attempts_notification_number_unique").on(
      table.notificationId,
      table.attemptNumber,
    ),
    check("notification_attempts_number_check", sql`${table.attemptNumber} > 0`),
    index("notification_attempts_notification_index").on(table.notificationId),
  ],
);
