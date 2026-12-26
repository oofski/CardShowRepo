CREATE TABLE "app"."bids" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"buyer_id" uuid NOT NULL,
	"card_id" uuid,
	"sealed_product_id" uuid,
	"grader" text,
	"grade" text,
	"title" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"is_anonymous" boolean NOT NULL,
	"payment_method_ref" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"ended_because" text,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"told_at" timestamp with time zone,
	CONSTRAINT "bids_grader_check" CHECK ("app"."bids"."grader" in ('PSA', 'BGS', 'SGC', 'CGC', 'TAG')),
	CONSTRAINT "bids_status_check" CHECK ("app"."bids"."status" in ('open', 'accepted', 'withdrawn', 'expired')),
	CONSTRAINT "bids_ended_because_check" CHECK ("app"."bids"."ended_because" in ('by_bidder', 'replaced', 'time', 'card_corrected', 'suspended')),
	CONSTRAINT "bids_amount_check" CHECK ("app"."bids"."amount_cents" > 0),
	CONSTRAINT "bids_currency_check" CHECK ("app"."bids"."currency" = 'USD'),
	CONSTRAINT "bids_product_check" CHECK (num_nonnulls("app"."bids"."card_id", "app"."bids"."sealed_product_id") = 1),
	CONSTRAINT "bids_slab_check" CHECK (num_nonnulls("app"."bids"."grader", "app"."bids"."grade") = case when "app"."bids"."card_id" is null then 0 else 2 end),
	CONSTRAINT "bids_ended_check" CHECK (("app"."bids"."status" in ('withdrawn', 'expired')) = ("app"."bids"."ended_because" is not null)
        and ("app"."bids"."status" = 'open') = ("app"."bids"."ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "app"."card_joins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"into_card_id" uuid NOT NULL,
	"identity_key" text NOT NULL,
	"made_by" uuid NOT NULL,
	CONSTRAINT "card_joins_identity_key_unique" UNIQUE("identity_key")
);
--> statement-breakpoint
CREATE TABLE "app"."follows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"seller_id" uuid,
	"show_id" uuid,
	"item_id" uuid,
	"item_title" text,
	"told_until" timestamp with time zone,
	"low_price_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	CONSTRAINT "follows_once" UNIQUE NULLS NOT DISTINCT("user_id","seller_id","show_id","item_id"),
	CONSTRAINT "follows_one_check" CHECK (num_nonnulls("app"."follows"."seller_id", "app"."follows"."show_id", "app"."follows"."item_id") = 1),
	CONSTRAINT "follows_seller_check" CHECK (("app"."follows"."seller_id" is null) = ("app"."follows"."told_until" is null)),
	CONSTRAINT "follows_item_check" CHECK (("app"."follows"."item_id" is null) = ("app"."follows"."item_title" is null) and ("app"."follows"."item_id" is not null or "app"."follows"."low_price_cents" is null)),
	CONSTRAINT "follows_price_check" CHECK ("app"."follows"."low_price_cents" >= 0),
	CONSTRAINT "follows_currency_check" CHECK ("app"."follows"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "app"."notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"reason" text NOT NULL,
	"note" text NOT NULL,
	"item_id" uuid,
	"rating_id" uuid,
	"about" text,
	"made_by" uuid NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"decided_at" timestamp with time zone,
	CONSTRAINT "notices_kind_check" CHECK ("app"."notices"."kind" in ('item_removed', 'rating_removed', 'warning', 'suspended')),
	CONSTRAINT "notices_reason_check" CHECK ("app"."notices"."reason" in ('scam', 'fake', 'stolen', 'wrong_card', 'gone', 'impersonation', 'abuse', 'spam', 'other')),
	CONSTRAINT "notices_status_check" CHECK ("app"."notices"."status" in ('sent', 'answered', 'kept', 'withdrawn')),
	CONSTRAINT "notices_answer_check" CHECK (("app"."notices"."answer" is null) = ("app"."notices"."answered_at" is null)
        and ("app"."notices"."status" <> 'sent' or "app"."notices"."answer" is null)
        and ("app"."notices"."status" not in ('answered', 'kept') or "app"."notices"."answer" is not null)),
	CONSTRAINT "notices_decided_check" CHECK (("app"."notices"."status" in ('kept', 'withdrawn')) = ("app"."notices"."decided_at" is not null)
        and ("app"."notices"."decided_at" is null) = ("app"."notices"."decided_by" is null)),
	CONSTRAINT "notices_about_check" CHECK (("app"."notices"."kind" = 'item_removed') = ("app"."notices"."about" is not null)
        and ("app"."notices"."kind" = 'item_removed' or "app"."notices"."item_id" is null)
        and ("app"."notices"."kind" = 'rating_removed') = ("app"."notices"."rating_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"seller_id" uuid,
	"group_id" uuid NOT NULL,
	"ref_id" uuid NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"happened_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"read_at" timestamp with time zone,
	"send_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notifications_kind_check" CHECK ("app"."notifications"."kind" in ('offer_received', 'offer_countered', 'offer_accepted', 'offer_declined', 'offer_ended', 'hold_ended', 'bid_received', 'bid_accepted', 'bid_ended', 'sale_paid', 'payment_failed', 'sale_cancelled', 'sale_shipped', 'sale_delivered', 'sale_completed', 'sale_refunded', 'dispute', 'message_received', 'want_offered', 'item_cheaper', 'seller_listed', 'show_changed', 'booth_changed', 'staff_invited', 'notice')),
	CONSTRAINT "notifications_count_check" CHECK ("app"."notifications"."count" > 0),
	CONSTRAINT "notifications_send_check" CHECK ("app"."notifications"."send_at" is null or "app"."notifications"."read_at" is null)
);
--> statement-breakpoint
CREATE TABLE "app"."want_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"product_key" text NOT NULL,
	"card" jsonb NOT NULL,
	"copy" text NOT NULL,
	"grader" text,
	"grade" text,
	"max_price_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	CONSTRAINT "want_items_once" UNIQUE NULLS NOT DISTINCT("user_id","product_key","copy","grader","grade"),
	CONSTRAINT "want_items_copy_check" CHECK ("app"."want_items"."copy" in ('any', 'raw', 'slab')),
	CONSTRAINT "want_items_grader_check" CHECK ("app"."want_items"."grader" in ('PSA', 'BGS', 'SGC', 'CGC', 'TAG')),
	CONSTRAINT "want_items_slab_check" CHECK (("app"."want_items"."copy" = 'slab' or "app"."want_items"."grader" is null) and ("app"."want_items"."grader" is not null or "app"."want_items"."grade" is null)),
	CONSTRAINT "want_items_price_check" CHECK ("app"."want_items"."max_price_cents" > 0),
	CONSTRAINT "want_items_currency_check" CHECK ("app"."want_items"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "app"."want_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"want_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	CONSTRAINT "want_matches_want_id_item_id_unique" UNIQUE("want_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "app"."reports" DROP CONSTRAINT "reports_subject_check";--> statement-breakpoint
ALTER TABLE "app"."reports" DROP CONSTRAINT "reports_reason_check";--> statement-breakpoint
ALTER TABLE "app"."reports" ALTER COLUMN "reporter_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."items" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD COLUMN "bid_id" uuid;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD COLUMN "decision" text;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD COLUMN "decided_by" uuid;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD COLUMN "notice_id" uuid;--> statement-breakpoint
-- By hand: until now a person closed them in the database, and wrote down no decision.
UPDATE "app"."reports" SET "decision" = 'none' WHERE "closed_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "is_anonymous" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."bids" ADD CONSTRAINT "bids_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."bids" ADD CONSTRAINT "bids_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "app"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."bids" ADD CONSTRAINT "bids_sealed_product_id_sealed_products_id_fk" FOREIGN KEY ("sealed_product_id") REFERENCES "app"."sealed_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."card_joins" ADD CONSTRAINT "card_joins_into_card_id_cards_id_fk" FOREIGN KEY ("into_card_id") REFERENCES "app"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."card_joins" ADD CONSTRAINT "card_joins_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_show_id_shows_id_fk" FOREIGN KEY ("show_id") REFERENCES "app"."shows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notices" ADD CONSTRAINT "notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notices" ADD CONSTRAINT "notices_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notices" ADD CONSTRAINT "notices_rating_id_ratings_id_fk" FOREIGN KEY ("rating_id") REFERENCES "app"."ratings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notices" ADD CONSTRAINT "notices_made_by_users_id_fk" FOREIGN KEY ("made_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notices" ADD CONSTRAINT "notices_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notifications" ADD CONSTRAINT "notifications_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."want_items" ADD CONSTRAINT "want_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."want_matches" ADD CONSTRAINT "want_matches_want_id_want_items_id_fk" FOREIGN KEY ("want_id") REFERENCES "app"."want_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bids_one_open_for_card" ON "app"."bids" USING btree ("card_id","grader","grade","buyer_id") WHERE "app"."bids"."status" = 'open' and "app"."bids"."card_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bids_one_open_for_box" ON "app"."bids" USING btree ("sealed_product_id","buyer_id") WHERE "app"."bids"."status" = 'open' and "app"."bids"."sealed_product_id" is not null;--> statement-breakpoint
CREATE INDEX "bids_card_id_index" ON "app"."bids" USING btree ("card_id","expires_at");--> statement-breakpoint
CREATE INDEX "bids_sealed_product_id_index" ON "app"."bids" USING btree ("sealed_product_id","expires_at");--> statement-breakpoint
CREATE INDEX "bids_buyer_index" ON "app"."bids" USING btree ("buyer_id","created_at","id");--> statement-breakpoint
CREATE INDEX "bids_due_index" ON "app"."bids" USING btree ("expires_at") WHERE "app"."bids"."status" = 'open';--> statement-breakpoint
CREATE INDEX "card_joins_into_card_id_index" ON "app"."card_joins" USING btree ("into_card_id");--> statement-breakpoint
CREATE INDEX "follows_seller_id_index" ON "app"."follows" USING btree ("seller_id") WHERE "app"."follows"."seller_id" is not null;--> statement-breakpoint
CREATE INDEX "follows_show_id_index" ON "app"."follows" USING btree ("show_id") WHERE "app"."follows"."show_id" is not null;--> statement-breakpoint
CREATE INDEX "follows_item_id_index" ON "app"."follows" USING btree ("item_id") WHERE "app"."follows"."item_id" is not null;--> statement-breakpoint
CREATE INDEX "notices_user_index" ON "app"."notices" USING btree ("user_id","created_at","id");--> statement-breakpoint
CREATE INDEX "notices_answered_index" ON "app"."notices" USING btree ("answered_at","id") WHERE "app"."notices"."status" = 'answered';--> statement-breakpoint
CREATE UNIQUE INDEX "notices_one_removal" ON "app"."notices" USING btree ("item_id") WHERE "app"."notices"."kind" = 'item_removed' and "app"."notices"."status" <> 'withdrawn';--> statement-breakpoint
CREATE UNIQUE INDEX "notices_one_suspension" ON "app"."notices" USING btree ("user_id") WHERE "app"."notices"."kind" = 'suspended' and "app"."notices"."status" <> 'withdrawn';--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_one_unread" ON "app"."notifications" USING btree ("user_id","kind","group_id") WHERE "app"."notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notifications_user_index" ON "app"."notifications" USING btree ("user_id","happened_at","id");--> statement-breakpoint
CREATE INDEX "notifications_due_index" ON "app"."notifications" USING btree ("send_at") WHERE "app"."notifications"."send_at" is not null;--> statement-breakpoint
CREATE INDEX "want_items_product_key_index" ON "app"."want_items" USING btree ("product_key");--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_bid_id_bids_id_fk" FOREIGN KEY ("bid_id") REFERENCES "app"."bids"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "app"."notices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cards_typed_index" ON "app"."cards" USING btree ("created_at","id") WHERE "app"."cards"."seller_id" is null and "app"."cards"."source" = 'seller';--> statement-breakpoint
CREATE UNIQUE INDEX "reports_found_once" ON "app"."reports" USING btree ("subject","subject_id","reason") WHERE "app"."reports"."reporter_id" is null;--> statement-breakpoint
CREATE INDEX "reports_subject_index" ON "app"."reports" USING btree ("subject","subject_id","created_at");--> statement-breakpoint
CREATE INDEX "reports_reporter_index" ON "app"."reports" USING btree ("reporter_id");--> statement-breakpoint
CREATE INDEX "reports_reported_index" ON "app"."reports" USING btree ("reported_user_id");--> statement-breakpoint
CREATE INDEX "sales_public_index" ON "app"."sales" USING btree ("completed_at","id") WHERE "app"."sales"."channel" = 'online' and "app"."sales"."state" = 'completed';--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_one_per_bid" UNIQUE("bid_id");--> statement-breakpoint
ALTER TABLE "app"."items" ADD CONSTRAINT "items_removed_check" CHECK ("app"."items"."removed_at" is null or "app"."items"."visibility" = 'private');--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_bid_check" CHECK ("app"."offers"."bid_id" is null or ("app"."offers"."status" = 'accepted' and "app"."offers"."channel" = 'online'
        and "app"."offers"."made_by" = 'buyer' and "app"."offers"."parent_offer_id" is null));--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_decision_check" CHECK ("app"."reports"."decision" in ('none', 'removed', 'warned', 'suspended'));--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_found_check" CHECK (("app"."reports"."reporter_id" is null) = ("app"."reports"."reason" in ('same_cert', 'photo_of_other')));--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_closed_check" CHECK (("app"."reports"."closed_at" is null) = ("app"."reports"."decision" is null));--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_subject_check" CHECK ("app"."reports"."subject" in ('item', 'message', 'person', 'rating'));--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_reason_check" CHECK ("app"."reports"."reason" in ('scam', 'fake', 'stolen', 'wrong_card', 'gone', 'impersonation', 'abuse', 'spam', 'other', 'same_cert', 'photo_of_other'));--> statement-breakpoint
CREATE VIEW "app"."public_sales" AS (select s.id, i.card_id, i.sealed_product_id, i.grader, i.grade, s.seller_id,
      s.charged_cents as total_cents, s.currency, s.sold_at, s.completed_at,
      b.handle as buyer_handle, b.display_name as buyer_name
    from app.sales s
    join app.items i on i.id = s.item_id
    join app.seller_accounts a on a.id = s.seller_id
    join app.users o on o.id = a.owner_user_id
    left join app.users b on b.id = s.buyer_id and not s.is_anonymous and b.status = 'active'
    where s.channel = 'online' and s.state = 'completed' and i.removed_at is null and o.status = 'active');