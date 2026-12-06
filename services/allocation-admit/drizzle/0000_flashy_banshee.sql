CREATE TABLE "candidate_projections" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"date_of_birth" date NOT NULL,
	"status" text NOT NULL,
	"accessibility_needs" text NOT NULL,
	"preferences" json NOT NULL,
	"application_time" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_projections_application_id_unique" UNIQUE("application_id")
);
--> statement-breakpoint
CREATE TABLE "centre_capacity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"seat_count" integer NOT NULL,
	"allocated_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "centre_capacity_centre_id_shift_id_unique" UNIQUE("centre_id","shift_id"),
	CONSTRAINT "centre_capacity_counts_check" CHECK ("centre_capacity"."seat_count" >= 0 AND "centre_capacity"."allocated_count" >= 0 AND "centre_capacity"."allocated_count" <= "centre_capacity"."seat_count")
);
--> statement-breakpoint
CREATE TABLE "centres" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"district_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"address" text NOT NULL,
	"ground_floor_available" boolean DEFAULT false NOT NULL,
	"scribe_available" boolean DEFAULT false NOT NULL,
	CONSTRAINT "centres_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "districts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "districts_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "exams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"exam_date" date NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seat_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"allocation_run_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"centre_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"allocated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "seat_allocations_run_candidate_unique" UNIQUE("allocation_run_id","candidate_id")
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_code" text NOT NULL,
	"shift_number" integer NOT NULL,
	"start_time" time NOT NULL,
	"end_time" time NOT NULL,
	CONSTRAINT "shifts_shift_code_unique" UNIQUE("shift_code"),
	CONSTRAINT "shifts_exam_id_shift_number_unique" UNIQUE("exam_id","shift_number")
);
--> statement-breakpoint
ALTER TABLE "centre_capacity" ADD CONSTRAINT "centre_capacity_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "centre_capacity" ADD CONSTRAINT "centre_capacity_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "centres" ADD CONSTRAINT "centres_district_id_districts_id_fk" FOREIGN KEY ("district_id") REFERENCES "public"."districts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_allocations_candidate_id_candidate_projections_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidate_projections"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_allocations_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_allocations_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_exam_id_exams_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "seat_allocation_one_current_per_candidate" ON "seat_allocations" USING btree ("candidate_id") WHERE "seat_allocations"."is_current" = true;