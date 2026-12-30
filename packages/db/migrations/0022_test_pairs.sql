CREATE TABLE "app"."test_pairs" (
	"admin_user_id" uuid PRIMARY KEY NOT NULL,
	"buyer_id" uuid NOT NULL,
	"seller_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "test_pairs_buyer_id_unique" UNIQUE("buyer_id"),
	CONSTRAINT "test_pairs_seller_id_unique" UNIQUE("seller_id")
);
--> statement-breakpoint
ALTER TABLE "app"."test_pairs" ADD CONSTRAINT "test_pairs_admin_user_id_users_id_fk" FOREIGN KEY ("admin_user_id") REFERENCES "app"."users"("id") ON DELETE no action ON UPDATE no action;