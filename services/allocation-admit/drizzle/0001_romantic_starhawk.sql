CREATE TABLE "allocation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"total_candidates" integer DEFAULT 0 NOT NULL,
	"allocated_candidates" integer DEFAULT 0 NOT NULL,
	"unallocated_candidates" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "allocation_runs_status_check" CHECK ("allocation_runs"."status" IN ('running', 'completed', 'failed')),
	CONSTRAINT "allocation_runs_counts_check" CHECK ("allocation_runs"."total_candidates" >= 0 AND "allocation_runs"."allocated_candidates" >= 0 AND "allocation_runs"."unallocated_candidates" >= 0 AND "allocation_runs"."allocated_candidates" + "allocation_runs"."unallocated_candidates" <= "allocation_runs"."total_candidates")
);
--> statement-breakpoint
ALTER TABLE "allocation_runs" ADD CONSTRAINT "allocation_runs_exam_id_exams_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exams"("id") ON DELETE no action ON UPDATE no action;