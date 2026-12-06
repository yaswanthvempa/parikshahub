CREATE TABLE "answer_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"question_number" integer NOT NULL,
	"accepted_answers" jsonb NOT NULL,
	"is_dropped" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_keys_exam_shift_version_question_unique" UNIQUE("exam_id","shift_id","version","question_number"),
	CONSTRAINT "answer_keys_version_check" CHECK ("answer_keys"."version" > 0),
	CONSTRAINT "answer_keys_question_number_check" CHECK ("answer_keys"."question_number" BETWEEN 1 AND 150),
	CONSTRAINT "answer_keys_accepted_answers_array_check" CHECK (jsonb_typeof("answer_keys"."accepted_answers") = 'array')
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
CREATE TABLE "scanned_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"answer_key_version" integer NOT NULL,
	"object_storage_key" text NOT NULL,
	"image_sha256" text NOT NULL,
	"answers" jsonb NOT NULL,
	"upload_status" text DEFAULT 'uploaded' NOT NULL,
	"processing_attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"trace_id" uuid NOT NULL,
	CONSTRAINT "scanned_sheets_object_storage_key_unique" UNIQUE("object_storage_key"),
	CONSTRAINT "scanned_sheets_candidate_allocation_unique" UNIQUE("candidate_id","allocation_id"),
	CONSTRAINT "scanned_sheets_upload_status_check" CHECK ("scanned_sheets"."upload_status" IN ('uploaded', 'processing', 'processed', 'failed')),
	CONSTRAINT "scanned_sheets_processing_attempts_check" CHECK ("scanned_sheets"."processing_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scoring_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scanned_sheet_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"answer_key_version" integer NOT NULL,
	"correct_count" integer NOT NULL,
	"wrong_count" integer NOT NULL,
	"blank_count" integer NOT NULL,
	"dropped_count" integer NOT NULL,
	"raw_marks" numeric(8, 2) NOT NULL,
	"trace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scoring_results_sheet_key_version_unique" UNIQUE("scanned_sheet_id","answer_key_version"),
	CONSTRAINT "scoring_results_counts_check" CHECK ("scoring_results"."correct_count" >= 0 AND "scoring_results"."wrong_count" >= 0 AND "scoring_results"."blank_count" >= 0 AND "scoring_results"."dropped_count" >= 0 AND "scoring_results"."correct_count" + "scoring_results"."wrong_count" + "scoring_results"."blank_count" + "scoring_results"."dropped_count" = 150),
	CONSTRAINT "scoring_results_key_version_check" CHECK ("scoring_results"."answer_key_version" > 0)
);
--> statement-breakpoint
ALTER TABLE "scoring_results" ADD CONSTRAINT "scoring_results_scanned_sheet_id_scanned_sheets_id_fk" FOREIGN KEY ("scanned_sheet_id") REFERENCES "public"."scanned_sheets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_keys_shift_version_index" ON "answer_keys" USING btree ("shift_id","version","question_number");--> statement-breakpoint
CREATE INDEX "outbox_events_unpublished_index" ON "outbox_events" USING btree ("occurred_at") WHERE "outbox_events"."published_at" IS NULL;--> statement-breakpoint
CREATE INDEX "scanned_sheets_status_index" ON "scanned_sheets" USING btree ("upload_status","uploaded_at");--> statement-breakpoint
CREATE INDEX "scoring_results_candidate_created_index" ON "scoring_results" USING btree ("candidate_id","created_at");