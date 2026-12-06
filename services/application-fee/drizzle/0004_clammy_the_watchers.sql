CREATE TABLE "objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" integer NOT NULL,
	"payment_id" integer NOT NULL,
	"objection_type" text DEFAULT 'fee_dispute' NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"resolution_notes" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "objections_status_check" CHECK ("objections"."status" in ('open', 'upheld', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "payment_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_id" integer NOT NULL,
	"payment_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"status" text NOT NULL,
	"amount_in_rupees" integer NOT NULL,
	"gateway_reference" text,
	"notes" text,
	"trace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"objection_id" uuid NOT NULL,
	"payment_id" integer NOT NULL,
	"applicant_id" integer NOT NULL,
	"amount_in_rupees" integer NOT NULL,
	"refund_reference" text NOT NULL,
	"status" text DEFAULT 'refunded' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_refund_reference_unique" UNIQUE("refund_reference"),
	CONSTRAINT "refunds_objection_id_unique" UNIQUE("objection_id"),
	CONSTRAINT "refunds_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "refunds_amount_check" CHECK ("refunds"."amount_in_rupees" > 0)
);
--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "application_number" text;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "photo_object_key" text;--> statement-breakpoint
ALTER TABLE "applicants" ADD COLUMN "photo_sha256" text;--> statement-breakpoint
ALTER TABLE "objections" ADD CONSTRAINT "objections_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objections" ADD CONSTRAINT "objections_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_objection_id_objections_id_fk" FOREIGN KEY ("objection_id") REFERENCES "public"."objections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_applicant_id_applicants_id_fk" FOREIGN KEY ("applicant_id") REFERENCES "public"."applicants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_transactions_applicant_created_index" ON "payment_transactions" USING btree ("applicant_id","created_at");--> statement-breakpoint
ALTER TABLE "applicants" ADD CONSTRAINT "applicants_application_number_unique" UNIQUE("application_number");