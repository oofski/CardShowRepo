CREATE TABLE "app"."waitlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email" text NOT NULL,
	"sells" boolean NOT NULL,
	"buys" boolean NOT NULL,
	"runs_shows" boolean NOT NULL,
	"place" text,
	CONSTRAINT "waitlist_email_unique" UNIQUE("email")
);
