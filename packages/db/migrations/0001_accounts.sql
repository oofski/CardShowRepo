CREATE TABLE "app"."audit_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"before" jsonb,
	"after" jsonb
);
--> statement-breakpoint
CREATE TABLE "app"."seller_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"provider_account_id" text,
	"payouts_enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "seller_accounts_one_per_owner" UNIQUE("owner_user_id"),
	CONSTRAINT "seller_accounts_provider_account_id_unique" UNIQUE("provider_account_id"),
	CONSTRAINT "seller_accounts_plan_check" CHECK ("app"."seller_accounts"."plan" in ('free', 'seller', 'team', 'corporate'))
);
--> statement-breakpoint
CREATE TABLE "app"."seller_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"email" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "seller_invites_email_check" CHECK ("app"."seller_invites"."email" = lower("app"."seller_invites"."email"))
);
--> statement-breakpoint
CREATE TABLE "app"."seller_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	CONSTRAINT "seller_members_seller_id_user_id_unique" UNIQUE("seller_id","user_id"),
	CONSTRAINT "seller_members_role_check" CHECK ("app"."seller_members"."role" in ('owner', 'staff'))
);
--> statement-breakpoint
CREATE TABLE "app"."users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"email" text,
	"email_confirmed_at" timestamp with time zone,
	"phone" text,
	"phone_confirmed_at" timestamp with time zone,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"verification_level" smallint DEFAULT 0 NOT NULL,
	"trusted_at" timestamp with time zone,
	"is_admin" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"age_confirmed_at" timestamp with time zone NOT NULL,
	"age_confirmed" integer NOT NULL,
	CONSTRAINT "users_handle_unique" UNIQUE("handle"),
	CONSTRAINT "users_handle_check" CHECK ("app"."users"."handle" ~ '^[a-z0-9_]{3,20}$'),
	CONSTRAINT "users_verification_level_check" CHECK ("app"."users"."verification_level" between 0 and 3),
	CONSTRAINT "users_status_check" CHECK ("app"."users"."status" in ('active', 'suspended'))
);
--> statement-breakpoint
ALTER TABLE "app"."audit_log" ADD CONSTRAINT "audit_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD CONSTRAINT "seller_accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."seller_invites" ADD CONSTRAINT "seller_invites_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."seller_members" ADD CONSTRAINT "seller_members_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."seller_members" ADD CONSTRAINT "seller_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_entity_index" ON "app"."audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_invites_one_open" ON "app"."seller_invites" USING btree ("seller_id","email") WHERE "app"."seller_invites"."accepted_at" is null and "app"."seller_invites"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "seller_invites_email_index" ON "app"."seller_invites" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "seller_members_one_owner" ON "app"."seller_members" USING btree ("seller_id") WHERE "app"."seller_members"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "seller_members_user_id_index" ON "app"."seller_members" USING btree ("user_id");