CREATE TABLE "app"."cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"identity_key" text NOT NULL,
	"sport" text NOT NULL,
	"brand" text NOT NULL,
	"year" text NOT NULL,
	"set_name" text NOT NULL,
	"insert_name" text NOT NULL,
	"card_number" text NOT NULL,
	"variation" text NOT NULL,
	"parallel" text NOT NULL,
	"player" text NOT NULL,
	"maker_code" text,
	"source" text NOT NULL,
	"created_by" uuid,
	CONSTRAINT "cards_identity_key_unique" UNIQUE("identity_key"),
	CONSTRAINT "cards_sport_check" CHECK ("app"."cards"."sport" in ('baseball', 'basketball', 'football', 'hockey', 'soccer', 'golf', 'tennis', 'boxing', 'mma', 'wrestling', 'racing', 'cricket', 'multi_sport', 'other')),
	CONSTRAINT "cards_year_check" CHECK ("app"."cards"."year" ~ '^[12][0-9]{3}(-[0-9]{2})?$'),
	CONSTRAINT "cards_maker_code_check" CHECK ("app"."cards"."maker_code" ~ '^CMP[0-9]{6}$')
);
--> statement-breakpoint
CREATE TABLE "app"."item_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"file_hash" text NOT NULL,
	"item_count" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seller_id" uuid NOT NULL,
	"card_id" uuid,
	"sealed_product_id" uuid,
	"serial" text,
	"grader" text,
	"cert_number" text,
	"grade" text,
	"price_cents" integer,
	"cost_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"sale_state" text DEFAULT 'available' NOT NULL,
	"ships" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "items_visibility_check" CHECK ("app"."items"."visibility" in ('private', 'teaser', 'next_show', 'live')),
	CONSTRAINT "items_sale_state_check" CHECK ("app"."items"."sale_state" in ('available', 'reserved', 'sold', 'shipped', 'delivered', 'completed', 'disputed', 'refunded')),
	CONSTRAINT "items_currency_check" CHECK ("app"."items"."currency" = 'USD'),
	CONSTRAINT "items_price_check" CHECK ("app"."items"."price_cents" >= 0 and "app"."items"."cost_cents" >= 0),
	CONSTRAINT "items_one_product_check" CHECK (num_nonnulls("app"."items"."card_id", "app"."items"."sealed_product_id") <= 1),
	CONSTRAINT "items_grader_check" CHECK ("app"."items"."grader" in ('PSA', 'BGS', 'SGC', 'CGC', 'TAG')),
	CONSTRAINT "items_serial_check" CHECK ("app"."items"."serial" ~ '^(-?[0-9]{1,6})?/[0-9]{1,6}$'),
	CONSTRAINT "items_cert_check" CHECK (num_nonnulls("app"."items"."grader", "app"."items"."cert_number") <> 1),
	CONSTRAINT "items_grade_check" CHECK ("app"."items"."grade" is null or "app"."items"."grader" is not null),
	CONSTRAINT "items_sealed_check" CHECK ("app"."items"."sealed_product_id" is null or num_nonnulls("app"."items"."grader", "app"."items"."serial") = 0),
	CONSTRAINT "items_unidentified_check" CHECK (num_nonnulls("app"."items"."card_id", "app"."items"."sealed_product_id") = 1 or ("app"."items"."grader" is not null and "app"."items"."visibility" = 'private')),
	CONSTRAINT "items_ungraded_check" CHECK ("app"."items"."grader" is null or "app"."items"."grade" is not null or "app"."items"."visibility" = 'private')
);
--> statement-breakpoint
CREATE TABLE "app"."sealed_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"upc" text,
	"sport" text NOT NULL,
	"brand" text NOT NULL,
	"year" text NOT NULL,
	"name" text NOT NULL,
	"box_type" text NOT NULL,
	"source" text NOT NULL,
	"created_by" uuid,
	CONSTRAINT "sealed_products_upc_unique" UNIQUE("upc"),
	CONSTRAINT "sealed_products_upc_check" CHECK ("app"."sealed_products"."upc" ~ '^[0-9]{14}$'),
	CONSTRAINT "sealed_products_sport_check" CHECK ("app"."sealed_products"."sport" in ('baseball', 'basketball', 'football', 'hockey', 'soccer', 'golf', 'tennis', 'boxing', 'mma', 'wrestling', 'racing', 'cricket', 'multi_sport', 'other')),
	CONSTRAINT "sealed_products_year_check" CHECK ("app"."sealed_products"."year" ~ '^[12][0-9]{3}(-[0-9]{2})?$'),
	CONSTRAINT "sealed_products_box_type_check" CHECK ("app"."sealed_products"."box_type" in ('hobby_box', 'jumbo_box', 'blaster', 'mega_box', 'hanger', 'fat_pack', 'cello_pack', 'retail_box', 'tin', 'pack', 'case', 'factory_set', 'other'))
);
--> statement-breakpoint
ALTER TABLE "app"."cards" ADD CONSTRAINT "cards_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."item_imports" ADD CONSTRAINT "item_imports_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."item_imports" ADD CONSTRAINT "item_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."items" ADD CONSTRAINT "items_seller_id_seller_accounts_id_fk" FOREIGN KEY ("seller_id") REFERENCES "app"."seller_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."items" ADD CONSTRAINT "items_card_id_cards_id_fk" FOREIGN KEY ("card_id") REFERENCES "app"."cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."items" ADD CONSTRAINT "items_sealed_product_id_sealed_products_id_fk" FOREIGN KEY ("sealed_product_id") REFERENCES "app"."sealed_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sealed_products" ADD CONSTRAINT "sealed_products_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cards_maker_code_index" ON "app"."cards" USING btree ("maker_code");--> statement-breakpoint
CREATE INDEX "item_imports_seller_id_file_hash_index" ON "app"."item_imports" USING btree ("seller_id","file_hash");--> statement-breakpoint
CREATE INDEX "items_seller_id_created_at_index" ON "app"."items" USING btree ("seller_id","created_at","id");--> statement-breakpoint
CREATE INDEX "items_published_index" ON "app"."items" USING btree ("seller_id") WHERE "app"."items"."visibility" <> 'private';--> statement-breakpoint
CREATE INDEX "items_card_id_index" ON "app"."items" USING btree ("card_id");--> statement-breakpoint
CREATE INDEX "items_sealed_product_id_index" ON "app"."items" USING btree ("sealed_product_id");--> statement-breakpoint
CREATE INDEX "items_cert_index" ON "app"."items" USING btree ("grader","cert_number");