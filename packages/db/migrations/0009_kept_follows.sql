ALTER TABLE "app"."follows" DROP CONSTRAINT "follows_item_check";--> statement-breakpoint
ALTER TABLE "app"."follows" DROP CONSTRAINT "follows_item_id_items_id_fk";
--> statement-breakpoint
ALTER TABLE "app"."follows" ADD COLUMN "item_seller_id" uuid;--> statement-breakpoint
-- Written by hand: whose the items are that someone follows already. All of them are still there.
UPDATE "app"."follows" SET "item_seller_id" = "items"."seller_id" FROM "app"."items" WHERE "items"."id" = "follows"."item_id";--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_item_seller_id_seller_accounts_id_fk" FOREIGN KEY ("item_seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_item_check" CHECK (("app"."follows"."item_id" is null) = ("app"."follows"."item_title" is null) and ("app"."follows"."item_id" is null) = ("app"."follows"."item_seller_id" is null)
        and ("app"."follows"."item_id" is not null or "app"."follows"."low_price_cents" is null));