import type { DatabaseConfig } from '@app/config';
import { Client } from 'pg';

import { addSampleData, type SampleSize } from './sample-data.ts';

export interface MarketSize extends SampleSize {
  buyers: number;
  /** Completed online. */
  sales: number;
  /** Open. */
  bids: number;
  /** Of the seller with the most items. */
  openOffers: number;
  /** Shows that are on now. */
  showsNow: number;
}

/** What one weekend has when the app is known: 100,000 listings and everything around them. */
export const WEEKEND_MARKET: MarketSize = {
  sellers: 1_000,
  cards: 60_000,
  boxes: 1_500,
  listings: 100_000,
  privateItems: 20_000,
  shows: 20,
  boothsPerShow: 40,
  buyers: 20_000,
  sales: 200_000,
  bids: 100_000,
  openOffers: 1_700,
  showsNow: 20,
};
/** A tenth of it, in some seconds. */
export const SMALL_MARKET: MarketSize = {
  sellers: 200,
  cards: 6_000,
  boxes: 150,
  listings: 10_000,
  privateItems: 2_000,
  shows: 20,
  boothsPerShow: 40,
  buyers: 2_000,
  sales: 20_000,
  bids: 10_000,
  openOffers: 300,
  showsNow: 4,
};

/**
 * Fills a migrated database with sample data and a market of buyers, sales, bids, offers, messages and news. It obeys
 * the rules in test/load/rules.ts. Popular cards have more of everything, and the first one has a fiftieth of all
 * listings and bids and a fortieth of all sales.
 *
 * Buyers are called buyer_0 and so on. bidder_0 to bidder_199 have never bid, so nothing keeps them from it.
 *
 * Without triggers and foreign keys, which would take minutes. The offers and addresses of old sales are missing.
 */
export async function addMarketData(
  database: Pick<DatabaseConfig, 'url' | 'tls'>,
  size: MarketSize,
): Promise<void> {
  await addSampleData(database, size);
  const client = new Client({
    connectionString: database.url,
    ssl: database.tls,
    application_name: 'market data',
  });
  await client.connect();
  try {
    await client.query(marketOf(size));
    // As a database that has been running for a while.
    await client.query('vacuum analyze');
  } finally {
    await client.end();
  }
}

const marketOf = ({ buyers, sales, bids, listings, openOffers, showsNow }: MarketSize) => `
  begin;
  set local session_replication_role = replica;
  select setseed(0.42);
  -- In the form of a real one, or our own answers would not fit their schema.
  create function pg_temp.id_of(name text) returns uuid immutable
    return overlay(overlay(md5(name) placing '4' from 13) placing 'a' from 17)::uuid;

  -- The ones with the most items first.
  create temp table a_seller on commit drop as
    select row_number() over (order by count(i.id) desc, a.id) - 1 as n, a.id, a.owner_user_id
    from app.seller_accounts a join app.users u on u.id = a.owner_user_id and u.status = 'active'
      left join app.items i on i.seller_id = a.id
    group by a.id;
  create temp table a_card on commit drop as
    select row_number() over (order by id) - 1 as n, id from app.cards;
  create temp table a_buyer on commit drop as
    select n, pg_temp.id_of('buyer ' || n) as id, 'buyer_' || n as handle, n % 200 = 199 as is_suspended
    from generate_series(0, ${buyers - 1}) n
    union all select null, pg_temp.id_of('bidder ' || n), 'bidder_' || n, false from generate_series(0, 199) n;
  insert into app.users (id, email, handle, display_name, verification_level, status, age_confirmed, age_confirmed_at)
    select id, handle || '@example.com', handle, handle, 1,
      case when is_suspended then 'suspended' else 'active' end, 18, now() from a_buyer;
  insert into app.addresses (user_id, name, line1, city, region, postal_code)
    select id, 'Someone', '1 Main St', 'Dallas', 'TX', '75201' from a_buyer;
  insert into app.notices (user_id, kind, reason, note, made_by)
    select id, 'suspended', 'scam', 'A sample', id from app.users where status = 'suspended';

  create temp table a_sale on commit drop as
    select g, gen_random_uuid() as item_id, random() as r, now() - random() * interval '700 days' as sold_at,
      case when g <= ${sales / 40} then 0
        else floor(power(random(), 1.5) * (select count(*) from a_card))::int end as card,
      floor(power(random(), 2.2) * (select count(*) from a_seller))::int as seller,
      floor(random() * ${buyers})::int as buyer
    from generate_series(1, ${sales}) g;
  insert into app.items (id, seller_id, card_id, grader, grade, cert_number, visibility, sale_state)
    select s.item_id, a.id, c.id, case when r < 0.55 then 'PSA' end,
      case when r < 0.3 then '10' when r < 0.45 then '9' when r < 0.55 then '8' end,
      case when r < 0.55 then (10000000 + g)::text end, 'live', 'completed'
    from a_sale s join a_seller a on a.n = s.seller join a_card c on c.n = s.card;
  insert into app.sales (id, item_id, seller_id, sold_by, buyer_id, offer_id, channel, state, payment_state,
      sold_at, completed_at, price_cents, shipping_paid_by, ship_to_id, is_anonymous)
    select gen_random_uuid(), s.item_id, a.id, a.owner_user_id, b.id, gen_random_uuid(), 'online', 'completed',
      'paid_out', sold_at, sold_at + interval '4 days', 1000 + g % 9000, 'seller', gen_random_uuid(), g % 3 > 0
    from a_sale s join a_seller a on a.n = s.seller join a_buyer b on b.n = s.buyer;

  -- Nobody bids both with and without a name.
  insert into app.bids (card_id, grader, grade, buyer_id, title, amount_cents, is_anonymous,
      payment_method_ref, status, created_at, expires_at, told_at)
    select c.id, 'PSA', (array['10', '9', '8'])[1 + g % 3], b.id, 'A card', 500 + g % 9000, b.n % 3 > 0, 'pm',
      'open', now() - interval '2 hours', now() + interval '1 day', now()
    from (select g, case when g <= ${bids / 50} then 0
        else floor(power(random(), 1.5) * (select count(*) from a_card))::int end as card
      from generate_series(1, ${bids}) g) p
    join a_card c on c.n = p.card join a_buyer b on b.n = p.g % ${buyers} and not b.is_suspended
    on conflict do nothing;

  -- With the triggers that make a listing of it.
  set local session_replication_role = origin;
  insert into app.items (seller_id, card_id, grader, grade, cert_number, price_cents, visibility, first_listed_at)
    select a.id, c.id, case when g % 3 > 0 then 'PSA' end,
      case when g % 3 > 0 then (array['10', '9', '8'])[g % 3] end,
      case when g % 3 > 0 then (90000000 + g)::text end, 10000 + g * 7, 'live', now() - g * interval '2 hours'
    from generate_series(1, ${listings / 50}) g join a_card c on c.n = 0
      join a_seller a on a.n = g % (select count(*) from a_seller);
  set local session_replication_role = replica;
  -- Nine in ten listings have photos, as if a worker had made them.
  insert into app.item_photos (item_id, kind, status, rendering, original_type)
    select item_id, kind, 'ready', 1, 'image/jpeg' from app.listings, unnest(array['front', 'back']) kind
    where hashtext(item_id::text) % 10 <> 0;

  -- Each show has forty of the sellers with the most items.
  insert into app.shows (id, name, venue, city, region, time_zone, days, starts_at, ends_at)
    select pg_temp.id_of('show now ' || n), 'Weekend Show ' || n, 'Hall ' || n, 'Dallas', 'TX', 'America/Chicago',
      jsonb_build_array(jsonb_build_object('opensAt', starts_at, 'closesAt', ends_at)), starts_at, ends_at
    from generate_series(0, ${showsNow - 1}) n,
      (select now() - interval '1 hour' as starts_at, now() + interval '3 days' as ends_at) today;
  insert into app.booths (show_id, seller_id, table_number, status, show_agrees)
    select pg_temp.id_of('show now ' || a.n % ${showsNow}), a.id, (1 + a.n / ${showsNow})::text, 'confirmed', true
    from a_seller a where a.n < ${showsNow} * 40;

  -- The first ones are open, each from another buyer. All of them have a conversation.
  insert into app.offers (item_id, seller_id, buyer_id, made_by, item_title, channel, amount_cents, status,
      expired_because, expires_at, created_at)
    select i.id, i.seller_id, b.id, 'buyer', 'A card', 'booth', 500,
      case when i.n < ${openOffers} then 'open' else 'expired' end,
      case when i.n >= ${openOffers} then 'time' end,
      now() + interval '1 day', now() - random() * interval '30 days'
    from (select id, seller_id, row_number() over (order by (
          select n from a_seller where id = items.seller_id) nulls last, id) - 1 as n
        from app.items where visibility = 'live' and sale_state = 'available') i
      join a_buyer b on b.n = i.n % ${buyers} and not b.is_suspended
    where i.n < ${buyers};
  insert into app.threads (item_id, seller_id, buyer_id, about, message_count, last_message_at)
    select item_id, seller_id, buyer_id, item_title, 4, created_at from app.offers;
  insert into app.messages (thread_id, sender_id, number, body)
    select t.id, t.buyer_id, n, 'Is this still there? I am at the show until three.'
    from app.threads t, generate_series(1, 4) n;

  insert into app.notifications (user_id, kind, group_id, ref_id, happened_at, read_at)
    select b.id, 'offer_countered', gen_random_uuid(), gen_random_uuid(), now() - random() * interval '80 days',
      case when g > 1 then now() end
    from a_buyer b, generate_series(1, 10) g;
  insert into app.want_items (user_id, product_key, card, copy)
    select w.buyer_id, c.identity_key, to_jsonb(c), 'any'
    from (select b.id as buyer_id, floor(power(random(), 1.5) * (select count(*) from a_card))::int as card
        from a_buyer b, generate_series(1, 3)) w
      join a_card r on r.n = w.card join app.cards c on c.id = r.id
    on conflict do nothing;
  insert into app.follows (user_id, seller_id, told_until)
    select f.buyer_id, a.id, now()
    from (select b.id as buyer_id, floor(power(random(), 2.2) * (select count(*) from a_seller))::int as seller
        from a_buyer b, generate_series(1, 2)) f
      join a_seller a on a.n = f.seller
    on conflict do nothing;
  commit`;
