-- contract: the kinds of news only get one more, which no version before writes.
ALTER TABLE "app"."notifications" DROP CONSTRAINT "notifications_kind_check";--> statement-breakpoint
ALTER TABLE "app"."follows" ADD COLUMN "known_as_teaser" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "signed_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."notifications" ADD CONSTRAINT "notifications_kind_check" CHECK ("app"."notifications"."kind" in ('offer_received', 'offer_countered', 'offer_accepted', 'offer_declined', 'offer_ended', 'hold_ended', 'bid_received', 'bid_accepted', 'bid_ended', 'sale_paid', 'payment_failed', 'sale_cancelled', 'sale_shipped', 'sale_delivered', 'sale_completed', 'sale_refunded', 'dispute', 'message_received', 'want_offered', 'item_cheaper', 'item_for_sale', 'seller_listed', 'show_changed', 'booth_changed', 'staff_invited', 'notice'));--> statement-breakpoint
-- Written by hand: who waits for a teaser already. Whoever knows a price has seen it for sale before.
UPDATE "app"."follows" SET "known_as_teaser" = true FROM "app"."items" WHERE "items"."id" = "follows"."item_id" AND "items"."visibility" = 'teaser' AND "follows"."low_price_cents" IS NULL;--> statement-breakpoint
-- Written by hand: the kept name of a card without a number had a # with nothing after it.
UPDATE "app"."bids" SET "title" = replace("title", ' # ', ' ') WHERE "title" LIKE '% # %';--> statement-breakpoint
UPDATE "app"."follows" SET "item_title" = replace("item_title", ' # ', ' ') WHERE "item_title" LIKE '% # %';--> statement-breakpoint
UPDATE "app"."notices" SET "about" = replace("about", ' # ', ' ') WHERE "about" LIKE '% # %';--> statement-breakpoint
UPDATE "app"."offers" SET "item_title" = replace("item_title", ' # ', ' ') WHERE "item_title" LIKE '% # %';--> statement-breakpoint
UPDATE "app"."threads" SET "about" = replace("about", ' # ', ' ') WHERE "about" LIKE '% # %';