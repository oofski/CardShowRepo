CREATE TABLE "app"."item_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"problem" text,
	"rendering" integer DEFAULT 0 NOT NULL,
	"corners" jsonb,
	"settings" jsonb,
	"checks" jsonb,
	"original_type" text,
	"stored_bytes" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "item_photos_kind_check" CHECK ("app"."item_photos"."kind" in ('front', 'back', 'other')),
	CONSTRAINT "item_photos_status_check" CHECK ("app"."item_photos"."status" in ('waiting', 'processing', 'ready', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "app"."item_photos" ADD CONSTRAINT "item_photos_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "item_photos_item_id_index" ON "app"."item_photos" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "item_photos_one_per_side" ON "app"."item_photos" USING btree ("item_id","kind") WHERE "app"."item_photos"."kind" in ('front', 'back') and "app"."item_photos"."rendering" > 0;