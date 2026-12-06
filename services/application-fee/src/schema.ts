import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export type DistrictPreferenceInput = {
  districtId: string;
  rank: number;
};

export const applicants = pgTable("applicants", {
  id: serial("id").primaryKey(),
  candidateId: uuid("candidate_id").defaultRandom().notNull().unique(),
  applicationId: uuid("application_id").defaultRandom().notNull().unique(),
  applicationNumber: text("application_number").unique(),
  fullName: text("full_name").notNull(),
  email: text("email").notNull().unique(),
  mobile: text("mobile").notNull().unique(),
  dateOfBirth: date("date_of_birth", { mode: "string" })
    .notNull()
    .default("2000-01-01"),
  accessibilityNeeds: text("accessibility_needs").notNull().default("none"),
  districtPreferences: jsonb("district_preferences").$type<
    DistrictPreferenceInput[]
  >(),
  photoObjectKey: text("photo_object_key"),
  photoSha256: text("photo_sha256"),
  passwordHash: text("password_hash"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    applicantId: integer("applicant_id")
      .notNull()
      .references(() => applicants.id),
    amountInRupees: integer("amount_in_rupees").notNull(),
    status: text("status", { enum: ["pending", "paid", "failed"] })
      .notNull()
      .default("pending"),
    gatewayPaymentReference: text("gateway_payment_reference"),
    hasFullFeeWaiver: boolean("has_full_fee_waiver").notNull().default(false),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("payments_applicant_id_unique").on(table.applicantId),
    check(
      "payments_status_check",
      sql`${table.status} in ('pending', 'paid', 'failed')`,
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

export const paymentTransactions = pgTable(
  "payment_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicantId: integer("applicant_id")
      .notNull()
      .references(() => applicants.id),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id),
    eventType: text("event_type", {
      enum: [
        "created",
        "waiver_applied",
        "callback_paid",
        "callback_failed",
        "retry_initiated",
        "refund_issued",
      ],
    }).notNull(),
    status: text("status").notNull(),
    amountInRupees: integer("amount_in_rupees").notNull(),
    gatewayReference: text("gateway_reference"),
    notes: text("notes"),
    traceId: uuid("trace_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("payment_transactions_applicant_created_index").on(
      table.applicantId,
      table.createdAt,
    ),
  ],
);

export const objections = pgTable(
  "objections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    applicantId: integer("applicant_id")
      .notNull()
      .references(() => applicants.id),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id),
    objectionType: text("objection_type", {
      enum: ["duplicate_charge", "answer_key", "fee_dispute"],
    })
      .notNull()
      .default("fee_dispute"),
    reason: text("reason").notNull(),
    status: text("status", { enum: ["open", "upheld", "rejected"] })
      .notNull()
      .default("open"),
    resolutionNotes: text("resolution_notes"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    check(
      "objections_status_check",
      sql`${table.status} in ('open', 'upheld', 'rejected')`,
    ),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    objectionId: uuid("objection_id")
      .notNull()
      .references(() => objections.id),
    paymentId: integer("payment_id")
      .notNull()
      .references(() => payments.id),
    applicantId: integer("applicant_id")
      .notNull()
      .references(() => applicants.id),
    amountInRupees: integer("amount_in_rupees").notNull(),
    refundReference: text("refund_reference").notNull().unique(),
    status: text("status", { enum: ["refunded"] })
      .notNull()
      .default("refunded"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("refunds_objection_id_unique").on(table.objectionId),
    unique("refunds_payment_id_unique").on(table.paymentId),
    check("refunds_amount_check", sql`${table.amountInRupees} > 0`),
  ],
);
