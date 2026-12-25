CREATE TABLE "app"."cert_lookups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"grader" text NOT NULL,
	"cert_number" text NOT NULL,
	"status" text NOT NULL,
	"record" jsonb,
	CONSTRAINT "cert_lookups_grader_cert_number_unique" UNIQUE("grader","cert_number"),
	CONSTRAINT "cert_lookups_grader_check" CHECK ("app"."cert_lookups"."grader" in ('PSA', 'BGS', 'SGC', 'CGC', 'TAG')),
	CONSTRAINT "cert_lookups_status_check" CHECK ("app"."cert_lookups"."status" in ('found', 'not_found', 'inactive'))
);
--> statement-breakpoint
CREATE TABLE "app"."grader_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"grader" text NOT NULL,
	"day" date NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "grader_calls_grader_day_unique" UNIQUE("grader","day")
);
