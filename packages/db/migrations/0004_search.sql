CREATE TABLE "app"."listings" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"seller_id" uuid NOT NULL,
	"words" "tsvector" NOT NULL,
	"extra_words" smallint NOT NULL,
	"year" smallint NOT NULL,
	"price_cents" integer,
	"listed_at" timestamp with time zone NOT NULL,
	"recommended_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."cards" ADD COLUMN "search_words" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."cards" ALTER COLUMN "search_words" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."cards" ADD COLUMN "extra_words" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."cards" ALTER COLUMN "extra_words" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."items" ADD COLUMN "first_listed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app"."sealed_products" ADD COLUMN "search_words" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."sealed_products" ALTER COLUMN "search_words" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "app"."listings" ADD CONSTRAINT "listings_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "app"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listings_words_index" ON "app"."listings" USING gin ("words") WITH (fastupdate=false);--> statement-breakpoint
CREATE INDEX "listings_seller_id_index" ON "app"."listings" USING btree ("seller_id");--> statement-breakpoint
CREATE INDEX "listings_year_index" ON "app"."listings" USING btree ("year");--> statement-breakpoint
CREATE INDEX "listings_recommended_index" ON "app"."listings" USING btree ("recommended_at","item_id");--> statement-breakpoint
CREATE INDEX "listings_newest_index" ON "app"."listings" USING btree ("listed_at","item_id");--> statement-breakpoint
CREATE INDEX "listings_price_low_index" ON "app"."listings" USING btree (coalesce("price_cents", 2147483647),"item_id");--> statement-breakpoint
CREATE INDEX "listings_price_high_index" ON "app"."listings" USING btree (coalesce("price_cents", -1),"item_id");--> statement-breakpoint
CREATE INDEX "users_suspended_index" ON "app"."users" USING btree ("id") WHERE "app"."users"."status" = 'suspended';--> statement-breakpoint
-- What follows was written by hand. drizzle knows no functions and triggers.
CREATE FUNCTION app.is_listed(visibility text, sale_state text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN visibility <> 'private' AND sale_state IN ('available', 'reserved');
--> statement-breakpoint
CREATE FUNCTION app.card_words(words text[], is_autograph boolean, is_rookie boolean) RETURNS tsvector
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN array_to_tsvector(words
  || CASE WHEN is_autograph THEN ARRAY['is:auto'] ELSE '{}' END
  || CASE WHEN is_rookie THEN ARRAY['is:rookie'] ELSE '{}' END);
--> statement-breakpoint
CREATE INDEX "cards_search_index" ON "app"."cards" USING gin (app.card_words("search_words", "is_autograph", "is_rookie"));
--> statement-breakpoint
-- The words of the card or box, of this copy (copyWords() in packages/domain has the same rule) and the tags.
CREATE FUNCTION app.listing_words(i app.items, c app.cards, b app.sealed_products) RETURNS tsvector
LANGUAGE sql STABLE
RETURN app.card_words(coalesce(c.search_words, b.search_words), c.is_autograph, c.is_rookie)
  || array_to_tsvector(array_remove(
  CASE
       WHEN i.sealed_product_id IS NOT NULL THEN '{}'
       WHEN i.grader IS NULL THEN ARRAY['is:raw']
       ELSE ARRAY['is:graded', 'g:' || lower(i.grader)]
         || ARRAY(SELECT 'g:' || word FROM unnest(string_to_array(lower(i.grade), ' ')) AS word)
     END
  || CASE WHEN i.serial IS NOT NULL
       THEN ARRAY['is:numbered', 's:' || i.serial, 's:/' || split_part(i.serial, '/', 2)] ELSE '{}' END
  || ARRAY[
       '=' || coalesce(c.sport, b.sport),
       '=' || i.visibility,
       '=s' || replace(i.seller_id::text, '-', ''),
       CASE WHEN i.visibility = 'live' AND i.ships THEN '=ships' END,
       CASE WHEN i.visibility <> 'teaser' AND i.price_cents IS NOT NULL THEN '=priced' END
     ],
  NULL));
--> statement-breakpoint
-- Writes the listings of these items. The caller has changed the items in this transaction, so
-- nobody else can change them now.
--
-- The cards are locked before anything of listings is. Whoever corrects one waits until we are done, and we
-- wait for them. Otherwise a listing could keep the old name. The order is that of the checklist import.
CREATE FUNCTION app.save_listings(changed uuid[]) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM app.cards WHERE id IN (SELECT card_id FROM app.items WHERE id = ANY (changed))
    ORDER BY identity_key FOR SHARE;
  PERFORM FROM app.sealed_products
    WHERE id IN (SELECT sealed_product_id FROM app.items WHERE id = ANY (changed)) ORDER BY id FOR SHARE;
  INSERT INTO app.listings
    (item_id, seller_id, words, extra_words, year, price_cents, listed_at, recommended_at)
  SELECT i.id, i.seller_id, app.listing_words(i, c, b), coalesce(c.extra_words, 0),
    left(coalesce(c.year, b.year), 4)::smallint,
    CASE WHEN i.visibility <> 'teaser' THEN i.price_cents END,
    i.first_listed_at,
    i.first_listed_at
      + CASE i.visibility WHEN 'live' THEN interval '14 days' WHEN 'next_show' THEN interval '7 days'
          ELSE interval '0' END
      + CASE WHEN i.visibility <> 'teaser' AND i.price_cents IS NOT NULL THEN interval '7 days'
          ELSE interval '0' END
  FROM app.items i
  LEFT JOIN app.cards c ON c.id = i.card_id
  LEFT JOIN app.sealed_products b ON b.id = i.sealed_product_id
  WHERE i.id = ANY (changed) AND app.is_listed(i.visibility, i.sale_state)
  ORDER BY i.id
  ON CONFLICT (item_id) DO UPDATE SET seller_id = excluded.seller_id, words = excluded.words,
    extra_words = excluded.extra_words, year = excluded.year, price_cents = excluded.price_cents,
    listed_at = excluded.listed_at, recommended_at = excluded.recommended_at;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.items_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    changed := ARRAY(SELECT id FROM new_rows WHERE app.is_listed(visibility, sale_state));
  ELSE
    DELETE FROM app.listings WHERE item_id IN (
      SELECT n.id FROM new_rows n JOIN old_rows o USING (id)
      WHERE app.is_listed(o.visibility, o.sale_state) AND NOT app.is_listed(n.visibility, n.sale_state));
    -- A search does not care about the rest, such as the cost or whether the item is reserved.
    changed := ARRAY(
      SELECT n.id FROM new_rows n JOIN old_rows o USING (id)
      WHERE app.is_listed(n.visibility, n.sale_state) AND
        (n.visibility, n.card_id, n.sealed_product_id, n.serial, n.grader, n.grade, n.price_cents, n.ships, n.seller_id, n.first_listed_at, true)
        IS DISTINCT FROM
        (o.visibility, o.card_id, o.sealed_product_id, o.serial, o.grader, o.grade, o.price_cents, o.ships, o.seller_id, o.first_listed_at, app.is_listed(o.visibility, o.sale_state)));
  END IF;
  IF cardinality(changed) > 0 THEN PERFORM app.save_listings(changed); END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- A corrected card or box. Only changes listings that are there: one that is missing here can belong to an
-- item that someone is taking down at this moment.
CREATE FUNCTION app.product_changed() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed uuid[] := ARRAY(
    SELECT n.id FROM new_rows n JOIN old_rows o USING (id)
    WHERE to_jsonb(n) - 'updated_at' IS DISTINCT FROM to_jsonb(o) - 'updated_at');
BEGIN
  IF cardinality(changed) = 0 THEN RETURN NULL; END IF;
  UPDATE app.listings l SET words = app.listing_words(i, c, b), extra_words = coalesce(c.extra_words, 0),
    year = left(coalesce(c.year, b.year), 4)::smallint
  FROM app.items i
  LEFT JOIN app.cards c ON c.id = i.card_id
  LEFT JOIN app.sealed_products b ON b.id = i.sealed_product_id
  WHERE l.item_id = i.id AND (i.card_id = ANY (changed) OR i.sealed_product_id = ANY (changed));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.remember_first_listing() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.first_listed_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER items_first_listing BEFORE INSERT OR UPDATE ON app.items
  FOR EACH ROW WHEN (NEW.visibility <> 'private' AND NEW.first_listed_at IS NULL)
  EXECUTE FUNCTION app.remember_first_listing();
--> statement-breakpoint
CREATE TRIGGER items_added AFTER INSERT ON app.items REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.items_changed();
--> statement-breakpoint
CREATE TRIGGER items_changed AFTER UPDATE ON app.items REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.items_changed();
--> statement-breakpoint
CREATE TRIGGER cards_changed AFTER UPDATE ON app.cards REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.product_changed();
--> statement-breakpoint
CREATE TRIGGER sealed_products_changed AFTER UPDATE ON app.sealed_products
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION app.product_changed();
--> statement-breakpoint
-- Items that were published before this migration.
UPDATE app.items SET first_listed_at = created_at WHERE visibility <> 'private';
