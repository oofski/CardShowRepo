CREATE TABLE "app"."booths" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"show_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"table_number" text,
	"status" text NOT NULL,
	"show_agrees" boolean NOT NULL,
	CONSTRAINT "booths_show_id_seller_id_unique" UNIQUE("show_id","seller_id"),
	CONSTRAINT "booths_status_check" CHECK ("app"."booths"."status" in ('invited', 'claimed', 'confirmed', 'refused')),
	CONSTRAINT "booths_table_number_check" CHECK ("app"."booths"."table_number" <> '')
);
--> statement-breakpoint
CREATE TABLE "app"."shows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"venue" text NOT NULL,
	"city" text NOT NULL,
	"region" text NOT NULL,
	"time_zone" text NOT NULL,
	"days" jsonb NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"website" text,
	"organizer_user_id" uuid,
	"cancelled_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "shows_time_check" CHECK ("app"."shows"."starts_at" < "app"."shows"."ends_at"),
	CONSTRAINT "shows_time_zone_check" CHECK ("app"."shows"."time_zone" like '%/%'),
	CONSTRAINT "shows_website_check" CHECK ("app"."shows"."website" like 'https://%')
);
--> statement-breakpoint
ALTER TABLE "app"."cards" ADD COLUMN "is_autograph" boolean;--> statement-breakpoint
ALTER TABLE "app"."cards" ADD COLUMN "is_rookie" boolean;--> statement-breakpoint
ALTER TABLE "app"."booths" ADD CONSTRAINT "booths_show_id_shows_id_fk" FOREIGN KEY ("show_id") REFERENCES "app"."shows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."booths" ADD CONSTRAINT "booths_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."shows" ADD CONSTRAINT "shows_organizer_user_id_users_id_fk" FOREIGN KEY ("organizer_user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booths_seller_id_index" ON "app"."booths" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "shows_ends_at_index" ON "app"."shows" USING btree ("ends_at");--> statement-breakpoint
CREATE INDEX "shows_organizer_user_id_index" ON "app"."shows" USING btree ("organizer_user_id");--> statement-breakpoint
CREATE VIEW "app"."public_booths" AS (select b.id, b.show_id, b.seller_id, b.table_number, b.status = 'confirmed' as is_confirmed,
      not exists (
        select 1 from app.booths other join app.shows earlier on earlier.id = other.show_id
        where other.seller_id = b.seller_id and other.id <> b.id
          and other.status in ('claimed', 'confirmed')
          and earlier.cancelled_at is null
          and earlier.ends_at > now() and earlier.ends_at <= s.starts_at
      ) as is_next,
      s.starts_at, s.ends_at
    from app.booths b
    join app.shows s on s.id = b.show_id
    join app.seller_accounts a on a.id = b.seller_id
    join app.users u on u.id = a.owner_user_id
    where b.status in ('claimed', 'confirmed') and s.cancelled_at is null and s.ends_at > now()
      and u.status = 'active');