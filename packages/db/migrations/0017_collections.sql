ALTER TABLE "app"."items" ADD COLUMN "in_collection_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "is_shop" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "collection_shown_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "items_collection_index" ON "app"."items" USING btree ("seller_id","created_at","id") WHERE "app"."items"."in_collection_since" is not null;--> statement-breakpoint
CREATE INDEX "users_collection_index" ON "app"."users" USING btree ("handle") WHERE "app"."users"."collection_shown_at" is not null;