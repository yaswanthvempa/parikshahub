CREATE TABLE "inbox_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"trace_id" uuid NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "normalization_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"formula_version" text DEFAULT 'shift-zscore-to-overall-v1' NOT NULL,
	"standard_deviation_method" text DEFAULT 'population' NOT NULL,
	"zero_shift_standard_deviation_rule" text DEFAULT 'overall_mean' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "normalization_versions_exam_version_unique" UNIQUE("exam_id","version"),
	CONSTRAINT "normalization_versions_version_check" CHECK ("normalization_versions"."version" > 0),
	CONSTRAINT "normalization_versions_formula_check" CHECK ("normalization_versions"."formula_version" = 'shift-zscore-to-overall-v1'),
	CONSTRAINT "normalization_versions_stddev_method_check" CHECK ("normalization_versions"."standard_deviation_method" = 'population'),
	CONSTRAINT "normalization_versions_zero_stddev_rule_check" CHECK ("normalization_versions"."zero_shift_standard_deviation_rule" = 'overall_mean')
);
--> statement-breakpoint
CREATE TABLE "normalized_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"result_revision_id" uuid NOT NULL,
	"revision_candidate_id" uuid NOT NULL,
	"raw_scoring_result_id" uuid NOT NULL,
	"normalization_version_id" uuid NOT NULL,
	"normalized_marks" numeric(8, 2) NOT NULL,
	"merit_rank" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "normalized_results_revision_candidate_unique" UNIQUE("result_revision_id","revision_candidate_id"),
	CONSTRAINT "normalized_results_revision_rank_unique" UNIQUE("result_revision_id","merit_rank"),
	CONSTRAINT "normalized_results_merit_rank_check" CHECK ("normalized_results"."merit_rank" > 0)
);
--> statement-breakpoint
CREATE TABLE "raw_scoring_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_event_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"answer_key_version" integer NOT NULL,
	"correct_count" integer NOT NULL,
	"wrong_count" integer NOT NULL,
	"blank_count" integer NOT NULL,
	"dropped_count" integer NOT NULL,
	"raw_marks" numeric(8, 2) NOT NULL,
	"trace_id" uuid NOT NULL,
	"scored_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "raw_scoring_results_source_event_id_unique" UNIQUE("source_event_id"),
	CONSTRAINT "raw_scoring_results_sheet_key_version_unique" UNIQUE("sheet_id","answer_key_version"),
	CONSTRAINT "raw_scoring_results_counts_check" CHECK ("raw_scoring_results"."correct_count" >= 0 AND "raw_scoring_results"."wrong_count" >= 0 AND "raw_scoring_results"."blank_count" >= 0 AND "raw_scoring_results"."dropped_count" >= 0 AND "raw_scoring_results"."correct_count" + "raw_scoring_results"."wrong_count" + "raw_scoring_results"."blank_count" + "raw_scoring_results"."dropped_count" = 150),
	CONSTRAINT "raw_scoring_results_answer_key_version_check" CHECK ("raw_scoring_results"."answer_key_version" > 0),
	CONSTRAINT "raw_scoring_results_marks_check" CHECK ("raw_scoring_results"."raw_marks" >= -37.5 AND "raw_scoring_results"."raw_marks" <= 150)
);
--> statement-breakpoint
CREATE TABLE "result_revision_candidates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"result_revision_id" uuid NOT NULL,
	"revision_shift_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"date_of_birth" date NOT NULL,
	"raw_scoring_result_id" uuid,
	CONSTRAINT "result_revision_candidates_revision_candidate_unique" UNIQUE("result_revision_id","candidate_id"),
	CONSTRAINT "result_revision_candidates_revision_sheet_unique" UNIQUE("result_revision_id","sheet_id")
);
--> statement-breakpoint
CREATE TABLE "result_revision_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"result_revision_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"answer_key_version" integer NOT NULL,
	"expected_candidate_count" integer NOT NULL,
	"raw_mean" numeric(12, 6),
	"raw_standard_deviation" numeric(12, 6),
	CONSTRAINT "result_revision_shifts_revision_shift_unique" UNIQUE("result_revision_id","shift_id"),
	CONSTRAINT "result_revision_shifts_answer_key_version_check" CHECK ("result_revision_shifts"."answer_key_version" > 0),
	CONSTRAINT "result_revision_shifts_expected_count_check" CHECK ("result_revision_shifts"."expected_candidate_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "result_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"normalization_version_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'collecting' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"overall_mean" numeric(12, 6),
	"overall_standard_deviation" numeric(12, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "result_revisions_exam_revision_unique" UNIQUE("exam_id","revision_number"),
	CONSTRAINT "result_revisions_revision_number_check" CHECK ("result_revisions"."revision_number" > 0),
	CONSTRAINT "result_revisions_reason_check" CHECK (length(trim("result_revisions"."reason")) > 0),
	CONSTRAINT "result_revisions_status_check" CHECK ("result_revisions"."status" IN ('collecting', 'ready', 'published'))
);
--> statement-breakpoint
ALTER TABLE "normalized_results" ADD CONSTRAINT "normalized_results_result_revision_id_result_revisions_id_fk" FOREIGN KEY ("result_revision_id") REFERENCES "public"."result_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalized_results" ADD CONSTRAINT "normalized_results_revision_candidate_id_result_revision_candidates_id_fk" FOREIGN KEY ("revision_candidate_id") REFERENCES "public"."result_revision_candidates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalized_results" ADD CONSTRAINT "normalized_results_raw_scoring_result_id_raw_scoring_results_id_fk" FOREIGN KEY ("raw_scoring_result_id") REFERENCES "public"."raw_scoring_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "normalized_results" ADD CONSTRAINT "normalized_results_normalization_version_id_normalization_versions_id_fk" FOREIGN KEY ("normalization_version_id") REFERENCES "public"."normalization_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revision_candidates" ADD CONSTRAINT "result_revision_candidates_result_revision_id_result_revisions_id_fk" FOREIGN KEY ("result_revision_id") REFERENCES "public"."result_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revision_candidates" ADD CONSTRAINT "result_revision_candidates_revision_shift_id_result_revision_shifts_id_fk" FOREIGN KEY ("revision_shift_id") REFERENCES "public"."result_revision_shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revision_candidates" ADD CONSTRAINT "result_revision_candidates_raw_scoring_result_id_raw_scoring_results_id_fk" FOREIGN KEY ("raw_scoring_result_id") REFERENCES "public"."raw_scoring_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revision_shifts" ADD CONSTRAINT "result_revision_shifts_result_revision_id_result_revisions_id_fk" FOREIGN KEY ("result_revision_id") REFERENCES "public"."result_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "result_revisions" ADD CONSTRAINT "result_revisions_normalization_version_id_normalization_versions_id_fk" FOREIGN KEY ("normalization_version_id") REFERENCES "public"."normalization_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "normalized_results_raw_revision_unique" ON "normalized_results" USING btree ("result_revision_id","raw_scoring_result_id");--> statement-breakpoint
CREATE INDEX "normalized_results_rank_index" ON "normalized_results" USING btree ("result_revision_id","merit_rank");--> statement-breakpoint
CREATE INDEX "raw_scoring_results_exam_shift_index" ON "raw_scoring_results" USING btree ("exam_id","shift_id","answer_key_version");--> statement-breakpoint
CREATE INDEX "result_revision_candidates_pending_index" ON "result_revision_candidates" USING btree ("result_revision_id") WHERE "result_revision_candidates"."raw_scoring_result_id" IS NULL;--> statement-breakpoint
CREATE INDEX "result_revision_shifts_shift_index" ON "result_revision_shifts" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "result_revisions_exam_status_index" ON "result_revisions" USING btree ("exam_id","status","revision_number");