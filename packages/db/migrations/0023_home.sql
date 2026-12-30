-- contract: the new rule is only about a column that no version before writes.
CREATE TABLE "app"."item_watchers" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"people" integer NOT NULL,
	"counted_on" date NOT NULL,
	CONSTRAINT "item_watchers_people_check" CHECK ("app"."item_watchers"."people" >= 3)
);
--> statement-breakpoint
CREATE TABLE "app"."wanted_cards" (
	"product_key" text PRIMARY KEY NOT NULL,
	"player" text NOT NULL,
	"grader" text,
	"grade" text,
	"people" integer NOT NULL,
	"sold" integer,
	"change_bps" integer,
	CONSTRAINT "wanted_cards_people_check" CHECK ("app"."wanted_cards"."people" >= 10),
	CONSTRAINT "wanted_cards_slab_check" CHECK (("app"."wanted_cards"."grader" is null) = ("app"."wanted_cards"."grade" is null))
);
--> statement-breakpoint
ALTER TABLE "app"."follows" ADD COLUMN "first_price_cents" integer;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD COLUMN "known_as_other" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."follows" ADD CONSTRAINT "follows_first_price_check" CHECK ("app"."follows"."first_price_cents" >= 0 and ("app"."follows"."item_id" is not null or "app"."follows"."first_price_cents" is null));--> statement-breakpoint
-- Written by hand: whoever has had no news about an item since they followed it knows no other price than the first one. For
-- all others it is lost, and stays empty.
UPDATE "app"."follows" SET "first_price_cents" = "low_price_cents" WHERE "item_id" is not null AND "updated_at" = "created_at";
