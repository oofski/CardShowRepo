CREATE TABLE "app"."blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"blocker_id" uuid NOT NULL,
	"blocked_id" uuid NOT NULL,
	CONSTRAINT "blocks_blocker_id_blocked_id_unique" UNIQUE("blocker_id","blocked_id"),
	CONSTRAINT "blocks_not_self_check" CHECK ("app"."blocks"."blocker_id" <> "app"."blocks"."blocked_id")
);
--> statement-breakpoint
CREATE TABLE "app"."expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"show_id" uuid,
	"spent_on" date NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "expenses_amount_check" CHECK ("app"."expenses"."amount_cents" > 0),
	CONSTRAINT "expenses_currency_check" CHECK ("app"."expenses"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "app"."messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"thread_id" uuid NOT NULL,
	"sender_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "messages_thread_id_number_unique" UNIQUE("thread_id","number")
);
--> statement-breakpoint
CREATE TABLE "app"."offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"made_by" text NOT NULL,
	"seller_user_id" uuid,
	"parent_offer_id" uuid,
	"item_title" text NOT NULL,
	"channel" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"shipping_paid_by" text,
	"shipping_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"expired_because" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "offers_one_answer" UNIQUE("parent_offer_id"),
	CONSTRAINT "offers_made_by_check" CHECK ("app"."offers"."made_by" in ('buyer', 'seller')),
	CONSTRAINT "offers_channel_check" CHECK ("app"."offers"."channel" in ('booth', 'online')),
	CONSTRAINT "offers_status_check" CHECK ("app"."offers"."status" in ('open', 'accepted', 'countered', 'declined', 'withdrawn', 'expired')),
	CONSTRAINT "offers_expired_because_check" CHECK ("app"."offers"."expired_because" in ('time', 'other_accepted', 'sold', 'price_lowered', 'item_changed', 'unavailable')),
	CONSTRAINT "offers_shipping_paid_by_check" CHECK ("app"."offers"."shipping_paid_by" in ('buyer', 'seller')),
	CONSTRAINT "offers_amount_check" CHECK ("app"."offers"."amount_cents" > 0),
	CONSTRAINT "offers_currency_check" CHECK ("app"."offers"."currency" = 'USD'),
	CONSTRAINT "offers_expired_check" CHECK (("app"."offers"."status" = 'expired') = ("app"."offers"."expired_because" is not null)),
	CONSTRAINT "offers_first_check" CHECK ("app"."offers"."made_by" = 'buyer' or "app"."offers"."parent_offer_id" is not null),
	CONSTRAINT "offers_shipping_check" CHECK (case "app"."offers"."channel"
        when 'booth' then "app"."offers"."shipping_paid_by" is null and "app"."offers"."shipping_cents" = 0
        else "app"."offers"."shipping_paid_by" is not null and "app"."offers"."shipping_cents" >= 0
          and ("app"."offers"."shipping_paid_by" = 'buyer') = ("app"."offers"."shipping_cents" > 0) end)
);
--> statement-breakpoint
CREATE TABLE "app"."reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reporter_id" uuid NOT NULL,
	"subject" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"reported_user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"listing" jsonb,
	"closed_at" timestamp with time zone,
	CONSTRAINT "reports_subject_check" CHECK ("app"."reports"."subject" in ('item', 'message', 'person')),
	CONSTRAINT "reports_reason_check" CHECK ("app"."reports"."reason" in ('scam', 'fake', 'stolen', 'abuse', 'spam', 'other'))
);
--> statement-breakpoint
CREATE TABLE "app"."reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"expires_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"release_reason" text,
	CONSTRAINT "reservations_offer_id_unique" UNIQUE("offer_id"),
	CONSTRAINT "reservations_release_reason_check" CHECK ("app"."reservations"."release_reason" in ('expired', 'cancelled_by_buyer', 'cancelled_by_seller', 'sold', 'sold_to_other')),
	CONSTRAINT "reservations_released_check" CHECK (("app"."reservations"."released_at" is null) = ("app"."reservations"."release_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "app"."sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"sold_by" uuid NOT NULL,
	"buyer_id" uuid,
	"offer_id" uuid,
	"show_id" uuid,
	"sold_at" timestamp with time zone NOT NULL,
	"price_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	CONSTRAINT "sales_item_id_unique" UNIQUE("item_id"),
	CONSTRAINT "sales_price_check" CHECK ("app"."sales"."price_cents" >= 0),
	CONSTRAINT "sales_currency_check" CHECK ("app"."sales"."currency" = 'USD'),
	CONSTRAINT "sales_buyer_check" CHECK (("app"."sales"."buyer_id" is null) = ("app"."sales"."offer_id" is null))
);
--> statement-breakpoint
CREATE TABLE "app"."threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_id" uuid,
	"seller_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"about" text NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone,
	CONSTRAINT "threads_item_id_buyer_id_unique" UNIQUE("item_id","buyer_id")
);
--> statement-breakpoint
ALTER TABLE "app"."blocks" ADD CONSTRAINT "blocks_blocker_id_users_id_fk" FOREIGN KEY ("blocker_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."blocks" ADD CONSTRAINT "blocks_blocked_id_users_id_fk" FOREIGN KEY ("blocked_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."expenses" ADD CONSTRAINT "expenses_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."expenses" ADD CONSTRAINT "expenses_show_id_shows_id_fk" FOREIGN KEY ("show_id") REFERENCES "app"."shows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD CONSTRAINT "messages_thread_id_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "app"."threads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."messages" ADD CONSTRAINT "messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_seller_user_id_users_id_fk" FOREIGN KEY ("seller_user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_parent_offer_id_fk" FOREIGN KEY ("parent_offer_id") REFERENCES "app"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reports" ADD CONSTRAINT "reports_reported_user_id_users_id_fk" FOREIGN KEY ("reported_user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reservations" ADD CONSTRAINT "reservations_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reservations" ADD CONSTRAINT "reservations_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."reservations" ADD CONSTRAINT "reservations_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "app"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_sold_by_users_id_fk" FOREIGN KEY ("sold_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_offer_id_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "app"."offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_show_id_shows_id_fk" FOREIGN KEY ("show_id") REFERENCES "app"."shows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."threads" ADD CONSTRAINT "threads_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."threads" ADD CONSTRAINT "threads_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."threads" ADD CONSTRAINT "threads_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expenses_seller_id_spent_on_index" ON "app"."expenses" USING btree ("seller_id","spent_on","id");--> statement-breakpoint
CREATE UNIQUE INDEX "offers_one_open" ON "app"."offers" USING btree ("item_id","buyer_id") WHERE "app"."offers"."status" = 'open';--> statement-breakpoint
CREATE INDEX "offers_item_id_buyer_id_index" ON "app"."offers" USING btree ("item_id","buyer_id");--> statement-breakpoint
CREATE INDEX "offers_seller_index" ON "app"."offers" USING btree ("seller_id","created_at","id") WHERE "app"."offers"."status" <> 'countered';--> statement-breakpoint
CREATE INDEX "offers_buyer_index" ON "app"."offers" USING btree ("buyer_id","created_at","id") WHERE "app"."offers"."status" <> 'countered';--> statement-breakpoint
CREATE INDEX "offers_due_index" ON "app"."offers" USING btree ("expires_at") WHERE "app"."offers"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "reports_one_open" ON "app"."reports" USING btree ("reporter_id","subject","subject_id") WHERE "app"."reports"."closed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "reservations_one_active" ON "app"."reservations" USING btree ("item_id") WHERE "app"."reservations"."released_at" is null;--> statement-breakpoint
CREATE INDEX "reservations_item_id_index" ON "app"."reservations" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "reservations_buyer_id_index" ON "app"."reservations" USING btree ("buyer_id");--> statement-breakpoint
CREATE INDEX "reservations_due_index" ON "app"."reservations" USING btree ("expires_at") WHERE "app"."reservations"."released_at" is null;--> statement-breakpoint
CREATE INDEX "sales_seller_id_sold_at_index" ON "app"."sales" USING btree ("seller_id","sold_at","id");--> statement-breakpoint
CREATE INDEX "sales_buyer_id_sold_at_index" ON "app"."sales" USING btree ("buyer_id","sold_at","id") WHERE "app"."sales"."buyer_id" is not null;--> statement-breakpoint
CREATE INDEX "threads_buyer_index" ON "app"."threads" USING btree ("buyer_id","last_message_at","id") WHERE "app"."threads"."message_count" > 0;--> statement-breakpoint
CREATE INDEX "threads_seller_index" ON "app"."threads" USING btree ("seller_id","last_message_at","id") WHERE "app"."threads"."message_count" > 0;