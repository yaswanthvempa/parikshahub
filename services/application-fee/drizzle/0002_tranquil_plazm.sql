CREATE TABLE "inbox_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"trace_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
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
ALTER TABLE "applicants" ADD COLUMN "candidate_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "application_id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "date_of_birth" date DEFAULT '2000-01-01' NOT NULL;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "accessibility_needs" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "district_preferences" jsonb;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "paid_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_index" ON "outbox_events" USING btree ("occurred_at") WHERE "outbox_events"."published_at" IS NULL;--> statement-breakpoint
ALTER TABLE "applicants" ADD CONSTRAINT "applicants_candidate_id_unique" UNIQUE("candidate_id");--> statement-breakpoint
ALTER TABLE "applicants" ADD CONSTRAINT "applicants_application_id_unique" UNIQUE("application_id");