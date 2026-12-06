CREATE TABLE "admit_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"allocation_id" uuid NOT NULL,
	"exam_id" uuid NOT NULL,
	"exam_name" text NOT NULL,
	"exam_date" date NOT NULL,
	"centre_id" uuid NOT NULL,
	"centre_name" text NOT NULL,
	"centre_code" text NOT NULL,
	"centre_address" text NOT NULL,
	"shift_id" uuid NOT NULL,
	"shift_number" integer NOT NULL,
	"shift_start_time" time NOT NULL,
	"shift_end_time" time NOT NULL,
	"verification_token" text NOT NULL,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "admit_cards_verification_token_unique" UNIQUE("verification_token")
);
--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_candidate_id_candidate_projections_candidate_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidate_projections"("candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_allocation_id_seat_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."seat_allocations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_exam_id_exams_id_fk" FOREIGN KEY ("exam_id") REFERENCES "public"."exams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_centre_id_centres_id_fk" FOREIGN KEY ("centre_id") REFERENCES "public"."centres"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "admit_cards_one_active_per_candidate" ON "admit_cards" USING btree ("candidate_id") WHERE "admit_cards"."is_current" = true;