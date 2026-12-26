CREATE TABLE "app"."addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"line1" text NOT NULL,
	"line2" text,
	"city" text NOT NULL,
	"region" text NOT NULL,
	"postal_code" text NOT NULL,
	"country" text DEFAULT 'US' NOT NULL,
	"replaced_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app"."chargebacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"provider_ref" text NOT NULL,
	"status" text NOT NULL,
	"is_refundable" boolean NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"reason" text NOT NULL,
	"respond_by" timestamp with time zone,
	CONSTRAINT "chargebacks_provider_ref_unique" UNIQUE("provider_ref"),
	CONSTRAINT "chargebacks_status_check" CHECK ("app"."chargebacks"."status" in ('open', 'won', 'lost')),
	CONSTRAINT "chargebacks_amount_check" CHECK ("app"."chargebacks"."amount_cents" >= 0),
	CONSTRAINT "chargebacks_currency_check" CHECK ("app"."chargebacks"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "app"."dispute_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"side" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"problem" text,
	CONSTRAINT "dispute_evidence_side_check" CHECK ("app"."dispute_evidence"."side" in ('buyer', 'seller')),
	CONSTRAINT "dispute_evidence_status_check" CHECK ("app"."dispute_evidence"."status" in ('waiting', 'processing', 'ready', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "app"."disputes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"status" text NOT NULL,
	"answer" text,
	"answer_note" text,
	"return_to_id" uuid,
	"decision" text,
	"decided_by" uuid,
	"decision_note" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "disputes_one_per_sale" UNIQUE("sale_id"),
	CONSTRAINT "disputes_reason_check" CHECK ("app"."disputes"."reason" in ('damaged', 'fake', 'wrong_item', 'not_received', 'check')),
	CONSTRAINT "disputes_status_check" CHECK ("app"."disputes"."status" in ('seller', 'admin', 'return', 'returning', 'closed')),
	CONSTRAINT "disputes_answer_check" CHECK ("app"."disputes"."answer" in ('refund', 'return', 'contest', 'none')),
	CONSTRAINT "disputes_decision_check" CHECK ("app"."disputes"."decision" in ('refunded', 'rejected', 'withdrawn', 'not_returned', 'money_went_back')),
	CONSTRAINT "disputes_closed_check" CHECK (("app"."disputes"."status" = 'closed') = ("app"."disputes"."closed_at" is not null)
        and ("app"."disputes"."status" = 'closed') = ("app"."disputes"."decision" is not null)),
	CONSTRAINT "disputes_note_check" CHECK (("app"."disputes"."reason" = 'check') = ("app"."disputes"."note" is null)),
	CONSTRAINT "disputes_return_check" CHECK ("app"."disputes"."status" not in ('return', 'returning') or "app"."disputes"."return_to_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "app"."money_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"payment_method_ref" text,
	"provider_ref" text,
	"attempt" integer DEFAULT 1 NOT NULL,
	"problem" text,
	CONSTRAINT "money_moves_provider_ref_unique" UNIQUE("provider_ref"),
	CONSTRAINT "money_moves_sale_id_kind_unique" UNIQUE("sale_id","kind"),
	CONSTRAINT "money_moves_kind_check" CHECK ("app"."money_moves"."kind" in ('charge', 'refund', 'transfer', 'reversal')),
	CONSTRAINT "money_moves_status_check" CHECK ("app"."money_moves"."status" in ('waiting', 'sending', 'done', 'cancelled', 'failed')),
	CONSTRAINT "money_moves_amount_check" CHECK ("app"."money_moves"."amount_cents" > 0),
	CONSTRAINT "money_moves_currency_check" CHECK ("app"."money_moves"."currency" = 'USD'),
	CONSTRAINT "money_moves_attempt_check" CHECK ("app"."money_moves"."attempt" > 0),
	CONSTRAINT "money_moves_done_check" CHECK ("app"."money_moves"."status" <> 'done' or "app"."money_moves"."provider_ref" is not null),
	CONSTRAINT "money_moves_payment_method_check" CHECK (("app"."money_moves"."kind" = 'charge') = ("app"."money_moves"."payment_method_ref" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."ratings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"side" text NOT NULL,
	"rater_id" uuid NOT NULL,
	"ratee_id" uuid NOT NULL,
	"stars" smallint NOT NULL,
	"comment" text,
	"visible_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "ratings_sale_id_side_unique" UNIQUE("sale_id","side"),
	CONSTRAINT "ratings_side_check" CHECK ("app"."ratings"."side" in ('buyer', 'seller')),
	CONSTRAINT "ratings_stars_check" CHECK ("app"."ratings"."stars" between 1 and 5),
	CONSTRAINT "ratings_not_self_check" CHECK ("app"."ratings"."rater_id" <> "app"."ratings"."ratee_id")
);
--> statement-breakpoint
CREATE TABLE "app"."shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sale_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"carrier" text NOT NULL,
	"tracking_number" text NOT NULL,
	"signature_required" boolean NOT NULL,
	"shipped_at" timestamp with time zone NOT NULL,
	"delivered_at" timestamp with time zone,
	"delivered_by" text,
	"replaced_at" timestamp with time zone,
	CONSTRAINT "shipments_direction_check" CHECK ("app"."shipments"."direction" in ('to_buyer', 'to_seller')),
	CONSTRAINT "shipments_carrier_check" CHECK ("app"."shipments"."carrier" in ('usps', 'ups', 'fedex')),
	CONSTRAINT "shipments_delivered_by_check" CHECK ("app"."shipments"."delivered_by" in ('receiver', 'deadline')),
	CONSTRAINT "shipments_delivered_check" CHECK (("app"."shipments"."delivered_at" is null) = ("app"."shipments"."delivered_by" is null))
);
--> statement-breakpoint
CREATE TABLE "app"."subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"plan" text NOT NULL,
	"price_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"state" text DEFAULT 'checkout' NOT NULL,
	"checkout_expires_at" timestamp with time zone NOT NULL,
	"provider_checkout_id" text,
	"provider_subscription_id" text,
	"period_ends_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"past_due_since" timestamp with time zone,
	CONSTRAINT "subscriptions_provider_checkout_id_unique" UNIQUE("provider_checkout_id"),
	CONSTRAINT "subscriptions_provider_subscription_id_unique" UNIQUE("provider_subscription_id"),
	CONSTRAINT "subscriptions_plan_check" CHECK ("app"."subscriptions"."plan" in ('seller', 'team')),
	CONSTRAINT "subscriptions_state_check" CHECK ("app"."subscriptions"."state" in ('checkout', 'active', 'past_due', 'stopped', 'ended')),
	CONSTRAINT "subscriptions_price_check" CHECK ("app"."subscriptions"."price_cents" > 0),
	CONSTRAINT "subscriptions_currency_check" CHECK ("app"."subscriptions"."currency" = 'USD'),
	CONSTRAINT "subscriptions_running_check" CHECK ("app"."subscriptions"."state" in ('checkout', 'ended')
        or ("app"."subscriptions"."provider_subscription_id" is not null and "app"."subscriptions"."period_ends_at" is not null)),
	CONSTRAINT "subscriptions_past_due_check" CHECK (("app"."subscriptions"."state" = 'past_due') = ("app"."subscriptions"."past_due_since" is not null))
);
--> statement-breakpoint
CREATE TABLE "app"."webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"type" text NOT NULL,
	"about" text NOT NULL,
	"object_ref" text NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_events_once" UNIQUE("provider","event_id"),
	CONSTRAINT "webhook_events_provider_check" CHECK ("app"."webhook_events"."provider" in ('stripe')),
	CONSTRAINT "webhook_events_about_check" CHECK ("app"."webhook_events"."about" in ('payment', 'refund', 'transfer', 'chargeback', 'seller_account', 'subscription'))
);
--> statement-breakpoint
ALTER TABLE "app"."sales" DROP CONSTRAINT "sales_item_id_unique";--> statement-breakpoint
ALTER TABLE "app"."reservations" DROP CONSTRAINT "reservations_release_reason_check";--> statement-breakpoint
ALTER TABLE "app"."sales" ALTER COLUMN "sold_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."offers" ADD COLUMN "payment_method_ref" text;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "channel" text DEFAULT 'booth' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "state" text DEFAULT 'completed' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "payment_state" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "payment_problem" text;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "ended_because" text;--> statement-breakpoint
-- Every sale so far was at a booth.
UPDATE "app"."sales" SET "completed_at" = "created_at";--> statement-breakpoint
ALTER TABLE "app"."sales" ALTER COLUMN "channel" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."sales" ALTER COLUMN "state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."sales" ALTER COLUMN "payment_state" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "shipping_paid_by" text;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "shipping_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "processing_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "app_fee_cents" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "charged_cents" integer GENERATED ALWAYS AS (price_cents + shipping_cents) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "seller_cents" integer GENERATED ALWAYS AS (price_cents + shipping_cents - processing_cents - app_fee_cents) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sales" ADD COLUMN "ship_to_id" uuid;--> statement-breakpoint
-- Until now nobody had a real account there.
UPDATE "app"."seller_accounts" SET "provider_account_id" = null, "payouts_enabled" = false WHERE "provider_account_id" LIKE 'stub\_%';--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "granted_plan" text;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "payouts_need" text;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "billing_customer_id" text;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "provider_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD COLUMN "provider_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."users" ADD COLUMN "provider_customer_id" text;--> statement-breakpoint
ALTER TABLE "app"."addresses" ADD CONSTRAINT "addresses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."chargebacks" ADD CONSTRAINT "chargebacks_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."dispute_evidence" ADD CONSTRAINT "dispute_evidence_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."dispute_evidence" ADD CONSTRAINT "dispute_evidence_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."disputes" ADD CONSTRAINT "disputes_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."disputes" ADD CONSTRAINT "disputes_return_to_id_addresses_id_fk" FOREIGN KEY ("return_to_id") REFERENCES "app"."addresses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."disputes" ADD CONSTRAINT "disputes_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."money_moves" ADD CONSTRAINT "money_moves_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ratings" ADD CONSTRAINT "ratings_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ratings" ADD CONSTRAINT "ratings_rater_id_users_id_fk" FOREIGN KEY ("rater_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."ratings" ADD CONSTRAINT "ratings_ratee_id_users_id_fk" FOREIGN KEY ("ratee_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."shipments" ADD CONSTRAINT "shipments_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "app"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."subscriptions" ADD CONSTRAINT "subscriptions_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "addresses_one_current" ON "app"."addresses" USING btree ("user_id") WHERE "app"."addresses"."replaced_at" is null;--> statement-breakpoint
CREATE INDEX "chargebacks_sale_id_index" ON "app"."chargebacks" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "chargebacks_open_index" ON "app"."chargebacks" USING btree ("sale_id") WHERE "app"."chargebacks"."status" = 'open';--> statement-breakpoint
CREATE INDEX "dispute_evidence_sale_id_index" ON "app"."dispute_evidence" USING btree ("sale_id","created_at");--> statement-breakpoint
CREATE INDEX "dispute_evidence_unfinished_index" ON "app"."dispute_evidence" USING btree ("updated_at") WHERE "app"."dispute_evidence"."status" <> 'ready';--> statement-breakpoint
CREATE INDEX "disputes_admin_index" ON "app"."disputes" USING btree ("created_at","id") WHERE "app"."disputes"."status" = 'admin';--> statement-breakpoint
CREATE INDEX "money_moves_open_index" ON "app"."money_moves" USING btree ("updated_at") WHERE "app"."money_moves"."status" in ('waiting', 'sending');--> statement-breakpoint
CREATE INDEX "ratings_ratee_index" ON "app"."ratings" USING btree ("ratee_id","side","visible_at","id") WHERE "app"."ratings"."removed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "shipments_one_current" ON "app"."shipments" USING btree ("sale_id","direction") WHERE "app"."shipments"."replaced_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_one_live" ON "app"."subscriptions" USING btree ("seller_id") WHERE "app"."subscriptions"."state" <> 'ended';--> statement-breakpoint
CREATE INDEX "subscriptions_seller_id_index" ON "app"."subscriptions" USING btree ("seller_id");--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_ship_to_id_addresses_id_fk" FOREIGN KEY ("ship_to_id") REFERENCES "app"."addresses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_one_per_item" ON "app"."sales" USING btree ("item_id") WHERE "app"."sales"."state" not in ('refunded', 'cancelled');--> statement-breakpoint
CREATE UNIQUE INDEX "sales_one_online_per_offer" ON "app"."sales" USING btree ("offer_id") WHERE "app"."sales"."channel" = 'online';--> statement-breakpoint
CREATE INDEX "sales_item_id_index" ON "app"."sales" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "sales_due_index" ON "app"."sales" USING btree ("due_at") WHERE "app"."sales"."due_at" is not null;--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD CONSTRAINT "seller_accounts_billing_customer_id_unique" UNIQUE("billing_customer_id");--> statement-breakpoint
ALTER TABLE "app"."users" ADD CONSTRAINT "users_provider_customer_id_unique" UNIQUE("provider_customer_id");--> statement-breakpoint
ALTER TABLE "app"."offers" ADD CONSTRAINT "offers_payment_method_check" CHECK (("app"."offers"."channel" = 'online' and "app"."offers"."made_by" = 'buyer') = ("app"."offers"."payment_method_ref" is not null));--> statement-breakpoint
ALTER TABLE "app"."reservations" ADD CONSTRAINT "reservations_release_reason_check" CHECK ("app"."reservations"."release_reason" in ('expired', 'cancelled_by_buyer', 'cancelled_by_seller', 'sold', 'sold_to_other', 'payment_failed'));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_channel_check" CHECK ("app"."sales"."channel" in ('booth', 'online'));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_payment_problem_check" CHECK ("app"."sales"."payment_problem" in ('declined', 'confirm'));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_ended_because_check" CHECK ("app"."sales"."ended_because" in ('payment_failed', 'cancelled_by_buyer', 'cancelled_by_seller', 'sold_at_booth', 'not_shipped', 'dispute', 'money_went_back'));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_shipping_paid_by_check" CHECK ("app"."sales"."shipping_paid_by" in ('buyer', 'seller'));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_fees_check" CHECK ("app"."sales"."processing_cents" >= 0 and "app"."sales"."app_fee_cents" >= 0 and "app"."sales"."seller_cents" >= 0);--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_state_check" CHECK (case "app"."sales"."state"
        when 'reserved' then "app"."sales"."payment_state" in ('processing', 'failed')
        when 'sold' then "app"."sales"."payment_state" = 'paid'
        when 'shipped' then "app"."sales"."payment_state" = 'paid'
        when 'delivered' then "app"."sales"."payment_state" = 'paid'
        when 'disputed' then "app"."sales"."payment_state" = 'paid'
        when 'completed' then "app"."sales"."payment_state" in ('payout_pending', 'paid_out') or "app"."sales"."channel" = 'booth'
        when 'refunded' then "app"."sales"."payment_state" in ('refund_pending', 'refunded')
        when 'cancelled' then "app"."sales"."payment_state" in ('cancelling', 'cancelled', 'refund_pending', 'refunded')
        else false end);--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_channel_shape_check" CHECK (case "app"."sales"."channel"
        when 'booth' then "app"."sales"."state" = 'completed' and "app"."sales"."payment_state" = 'none'
          and "app"."sales"."shipping_paid_by" is null and "app"."sales"."ship_to_id" is null
          and "app"."sales"."shipping_cents" + "app"."sales"."processing_cents" + "app"."sales"."app_fee_cents" = 0
        else "app"."sales"."payment_state" <> 'none' and "app"."sales"."buyer_id" is not null and "app"."sales"."show_id" is null
          and "app"."sales"."ship_to_id" is not null and "app"."sales"."shipping_paid_by" is not null
          and ("app"."sales"."shipping_paid_by" = 'buyer') = ("app"."sales"."shipping_cents" > 0) end);--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_due_check" CHECK (("app"."sales"."state" in ('completed', 'refunded', 'cancelled')) = ("app"."sales"."due_at" is null));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_ended_check" CHECK (("app"."sales"."state" in ('refunded', 'cancelled')) = ("app"."sales"."ended_because" is not null));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_sold_check" CHECK (("app"."sales"."state" in ('reserved', 'cancelled')) = ("app"."sales"."sold_at" is null));--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_completed_check" CHECK ("app"."sales"."state" <> 'completed' or "app"."sales"."completed_at" is not null);--> statement-breakpoint
ALTER TABLE "app"."sales" ADD CONSTRAINT "sales_problem_check" CHECK (("app"."sales"."payment_state" = 'failed') = ("app"."sales"."payment_problem" is not null));--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD CONSTRAINT "seller_accounts_granted_plan_check" CHECK ("app"."seller_accounts"."granted_plan" in ('seller', 'team', 'corporate'));--> statement-breakpoint
ALTER TABLE "app"."seller_accounts" ADD CONSTRAINT "seller_accounts_payouts_need_check" CHECK ("app"."seller_accounts"."payouts_need" in ('details', 'review', 'support'));