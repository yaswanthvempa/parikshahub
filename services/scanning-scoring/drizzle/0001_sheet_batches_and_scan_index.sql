CREATE TABLE IF NOT EXISTS "sheet_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_external_ref" text NOT NULL,
	"exam_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"expected_sheet_count" integer NOT NULL,
	"status" text DEFAULT 'uploading' NOT NULL,
	"trace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "sheet_batches_batch_external_ref_unique" UNIQUE("batch_external_ref"),
	CONSTRAINT "sheet_batches_expected_count_check" CHECK ("sheet_batches"."expected_sheet_count" > 0),
	CONSTRAINT "sheet_batches_status_check" CHECK ("sheet_batches"."status" IN ('uploading', 'completed'))
);--> statement-breakpoint
ALTER TABLE "scanned_sheets" ADD COLUMN IF NOT EXISTS "batch_id" uuid;--> statement-breakpoint
ALTER TABLE "scanned_sheets" ADD COLUMN IF NOT EXISTS "scan_index" integer;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "scanned_sheets" ADD CONSTRAINT "scanned_sheets_batch_id_sheet_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."sheet_batches"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "scanned_sheets_batch_scan_index_unique" ON "scanned_sheets" USING btree ("batch_id","scan_index") WHERE "scanned_sheets"."batch_id" IS NOT NULL AND "scanned_sheets"."scan_index" IS NOT NULL;
