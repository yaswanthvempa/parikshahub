CREATE TABLE "admit_card_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"run_type" text DEFAULT 'bulk' NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"total_cards" integer DEFAULT 0 NOT NULL,
	"generated_cards" integer DEFAULT 0 NOT NULL,
	"failed_cards" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "admit_card_runs_type_check" CHECK ("admit_card_runs"."run_type" IN ('bulk', 'priority')),
	CONSTRAINT "admit_card_runs_status_check" CHECK ("admit_card_runs"."status" IN ('running', 'completed', 'failed'))
);
--> statement-breakpoint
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
ALTER TABLE "admit_cards" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "generation_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "pdf_object_key" text;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "pdf_sha256" text;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "failure_reason" text;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "generated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD COLUMN "withdrawn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidate_projections" ADD COLUMN "applicant_id" integer;--> statement-breakpoint
ALTER TABLE "candidate_projections" ADD COLUMN "payment_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "admit_card_runs" ADD CONSTRAINT "admit_card_runs_exam_id_exams_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_index" ON "outbox_events" USING btree ("occurred_at") WHERE "outbox_events"."published_at" IS NULL;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_run_id_admit_card_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."admit_card_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_candidate_version_unique" UNIQUE("candidate_id","version");--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_generation_status_check" CHECK ("admit_cards"."generation_status" IN ('pending', 'ready', 'failed', 'withdrawn'));