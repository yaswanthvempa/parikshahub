CREATE TABLE "notification_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"notification_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"provider" text NOT NULL,
	"outcome" text NOT NULL,
	"will_deliver" boolean,
	"error_message" text,
	"attempted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"receipt_at" timestamp with time zone,
	CONSTRAINT "notification_attempts_notification_number_unique" UNIQUE("notification_id","attempt_number"),
	CONSTRAINT "notification_attempts_number_check" CHECK ("notification_attempts"."attempt_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "notification_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"result_revision_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"phone_number" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"receipt_due_at" timestamp with time zone,
	"will_deliver" boolean,
	"failure_reason" text,
	"trace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_records_candidate_revision_channel_unique" UNIQUE("candidate_id","result_revision_id","channel"),
	CONSTRAINT "notification_records_attempts_check" CHECK ("notification_records"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"trace_id" uuid NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"event" jsonb NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "result_revision_candidates" ADD COLUMN "mobile" text;--> statement-breakpoint
ALTER TABLE "notification_attempts" ADD CONSTRAINT "notification_attempts_notification_id_notification_records_id_fk" FOREIGN KEY ("notification_id") REFERENCES "public"."notification_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_records" ADD CONSTRAINT "notification_records_result_revision_id_result_revisions_id_fk" FOREIGN KEY ("result_revision_id") REFERENCES "public"."result_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_attempts_notification_index" ON "notification_attempts" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX "notification_records_due_index" ON "notification_records" USING btree ("status","next_attempt_at","receipt_due_at");--> statement-breakpoint
CREATE INDEX "outbox_events_pending_index" ON "outbox_events" USING btree ("occurred_at") WHERE "outbox_events"."published_at" IS NULL;