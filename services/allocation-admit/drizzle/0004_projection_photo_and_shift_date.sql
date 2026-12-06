ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "shift_date" date;--> statement-breakpoint
ALTER TABLE "candidate_projections" ADD COLUMN IF NOT EXISTS "application_number" text;--> statement-breakpoint
ALTER TABLE "candidate_projections" ADD COLUMN IF NOT EXISTS "photo_object_key" text;--> statement-breakpoint
ALTER TABLE "candidate_projections" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
