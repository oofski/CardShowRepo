CREATE TABLE "app"."change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"made_by" uuid NOT NULL,
	"text" text NOT NULL,
	"place" text NOT NULL,
	"state" text DEFAULT 'new' NOT NULL,
	"version" text,
	"answer" text,
	CONSTRAINT "change_requests_place_check" CHECK ("app"."change_requests"."place" in ('phone', 'computer', 'both')),
	CONSTRAINT "change_requests_state_check" CHECK ("app"."change_requests"."state" in ('new', 'doing', 'live', 'later')),
	CONSTRAINT "change_requests_version_check" CHECK (("app"."change_requests"."state" = 'live') = ("app"."change_requests"."version" is not null))
);
--> statement-breakpoint
ALTER TABLE "app"."change_requests" ADD CONSTRAINT "change_requests_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;