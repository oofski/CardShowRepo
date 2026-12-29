-- contract: the new rule is only about a column that no version before writes.
ALTER TABLE "app"."items" ADD COLUMN "collection_offers_off_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD COLUMN "in_collection" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "collection_offers_off_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_collection_check" CHECK (not "app"."offers"."in_collection" or "app"."offers"."channel" = 'booth');