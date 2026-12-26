import { booths, cards, publicBooths, publicSales, sellerAccounts } from '@app/db';
import { addSampleData } from '@app/db/testing';
import { and, desc, ne, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { hasCardWords, isPublic } from '../src/public-cards.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

/** PRD section 7, and what M3 has to pass (AGENTS.md section 11). */
const LIMIT_MS = 1_000;
const LISTINGS = 100_000;
const BIDS = 100_000;
const SALES = 200_000;

/**
 * Bids and completed online sales, more often for popular cards. One card has 2,000 listings, 2,000 bids and
 * 5,000 sales. Without triggers and foreign keys, which would take minutes, so what a public page never reads
 * is not there: the offers and the addresses. Returns that card.
 */
async function addMarket(): Promise<string> {
  await api.database.query(`
    begin;
    set local session_replication_role = replica;
    select setseed(0.42);
    create temp table a_seller on commit drop as
      select row_number() over (order by id) - 1 as n, id, owner_user_id from app.seller_accounts;
    create temp table a_card on commit drop as
      select row_number() over (order by id) - 1 as n, id from app.cards;
    create temp table a_buyer on commit drop as
      select n, gen_random_uuid() as id from generate_series(0, 19999) n;
    insert into app.users (id, email, handle, display_name, verification_level, status, age_confirmed, age_confirmed_at)
      select id, 'buyer' || n || '@example.com', 'buyer_' || n, 'Buyer ' || n, 1,
        case when n % 200 = 0 then 'suspended' else 'active' end, 18, now() from a_buyer;
    create temp table a_sale on commit drop as
      select g, gen_random_uuid() as item_id, random() as r, now() - random() * interval '700 days' as sold_at,
        case when g <= 5000 then 0 else floor(power(random(), 1.5) * (select count(*) from a_card))::int end as card,
        floor(power(random(), 2.2) * (select count(*) from a_seller))::int as seller,
        floor(random() * 20000)::int as buyer
      from generate_series(1, ${SALES}) g;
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
    insert into app.bids (card_id, grader, grade, buyer_id, title, amount_cents, is_anonymous,
        payment_method_ref, status, created_at, expires_at)
      select c.id, 'PSA', (array['10', '9', '8'])[1 + g % 3], b.id, 'A card', 500 + g % 9000, g % 3 > 0, 'pm',
        'open', now() - interval '2 hours', now() + interval '1 day'
      from (select g, case when g <= 2000 then 0
          else floor(power(random(), 1.5) * (select count(*) from a_card))::int end as card
        from generate_series(1, ${BIDS}) g) p
      join a_card c on c.n = p.card join a_buyer b on b.n = p.g % 20000
      on conflict do nothing;
    set local session_replication_role = origin;
    insert into app.items (seller_id, card_id, grader, grade, cert_number, price_cents, visibility, first_listed_at)
      select (select id from a_seller where n = g % 997), (select id from a_card where n = 0),
        case when g % 3 > 0 then 'PSA' end, case when g % 3 > 0 then (array['10', '9', '8'])[g % 3] end,
        case when g % 3 > 0 then (90000000 + g)::text end, 10000 + g * 7, 'live', now()
      from generate_series(1, 2000) g;
    commit`);
  for (const table of ['users', 'items', 'listings', 'sales', 'bids']) {
    await api.database.query(`vacuum analyze app.${table}`);
  }
  const [card] = await api.database.query(`select id from app.cards order by id limit 1`);
  return String(card?.['id']);
}

let api: TestApi;
let popularCard: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  await addSampleData(api.database.config, {
    sellers: 1_000,
    cards: 60_000,
    boxes: 1_500,
    listings: LISTINGS,
    privateItems: 20_000,
    shows: 20,
    boothsPerShow: 300,
  });
  popularCard = await addMarket();
}, 180_000);
afterAll(() => api.close());

/** The slowest of three times, as someone waits for it. */
async function timeOf(url: string, who?: Person) {
  let slowest = 0;
  let body = '';
  for (let run = 0; run < 3; run += 1) {
    const start = performance.now();
    const response = await api.call(who, 'GET', url);
    slowest = Math.max(slowest, performance.now() - start);
    expect(response.statusCode).toBe(200);
    ({ body } = response);
  }
  return { slowest, body };
}

interface Found {
  listings: { id: string }[];
  total: { count: number; isMore: boolean };
  next: string | null;
}

describe(`with ${LISTINGS} listings`, () => {
  it.each([
    'sort=newest',
    'sort=price_low',
    'sport=baseball&graded=true&sort=price_high',
    'q=ohtani',
    'q=topps',
    'q=topps&sort=price_low',
    'q=topps chrome refractor&sort=newest',
    'q=wembanyama prizm silver psa 10',
    'q=wemb',
    'q=wembenyama', // corrected
    'q=a',
    'q=zzzzqq',
    'q=panini bowman&sort=newest', // both are frequent, and never together
    'q=topps -chrome',
    'autograph=true&rookie=true&priced=true',
    'ships=true&sort=price_high',
    'minPriceCents=50000&maxPriceCents=52000&sort=newest',
    'minYear=1955&maxYear=1960&sort=price_low',
  ])('%s takes less than a second', async (query) => {
    const { slowest, body } = await timeOf(`/v1/listings?${encodeURI(query)}`);
    const { listings, total } = JSON.parse(body) as Found;
    expect(listings.length).toBe(Math.min(total.count, 48));
    expect(slowest).toBeLessThan(LIMIT_MS);
  });

  it('is as fast for a show, a booth, a later page and one listing', async () => {
    const [booth] = await api.db
      .select()
      .from(publicBooths)
      .orderBy(desc(publicBooths.id))
      .limit(1);
    if (booth === undefined) throw new Error('There is no booth');
    const first = await timeOf(`/v1/listings?showId=${booth.showId}&q=topps`);
    const { listings, next } = JSON.parse(first.body) as Found;
    const times = [first];
    for (const url of [
      `/v1/listings?showId=${booth.showId}&q=topps&after=${next}`,
      `/v1/listings?boothId=${booth.id}`,
      `/v1/listings/${listings[0]?.id}`,
      `/v1/shows/${booth.showId}/booths`,
      '/v1/shows',
    ]) {
      times.push(await timeOf(url));
    }
    expect(Math.max(...times.map((time) => time.slowest))).toBeLessThan(LIMIT_MS);
  });

  it.each(['q=topps', 'q=psa 10', 'q=zzzzqq', 'sport=golf', 'player=trout'])(
    'finds cards of the catalog as fast: %s',
    async (query) => {
      const { slowest } = await timeOf(`/v1/cards?${encodeURI(query)}`);
      expect(slowest).toBeLessThan(LIMIT_MS);
    },
  );

  it('does not read all sales to find cards', async () => {
    // It would still take less than a second here, but longer with every sale.
    const query = api.db
      .select({ id: cards.id })
      .from(cards)
      .where(and(hasCardWords('topps'), isPublic(api.db)))
      .toSQL();
    const plan = await api.database.query(`explain ${query.sql}`, query.params);
    expect(JSON.stringify(plan)).toContain('sales_item_id_index');
    expect(JSON.stringify(plan)).not.toContain('Seq Scan on sales');
  });

  it('finds what someone looks for as fast, also at a show that Postgres knows nothing about', async () => {
    const reader = await api.addPerson();
    await api.db.execute(sql`
      insert into app.want_items (user_id, product_key, card, copy)
      select ${reader.id}, identity_key, to_jsonb(card), 'any' from (
        select c.* from app.cards c join app.items i on i.card_id = c.id where c.seller_id is null
        group by c.id order by count(*) desc limit 500) card`);
    // After the last "analyze": as the first tables of the next show.
    const showId = await api.addShow();
    const claimed = { showId, status: 'claimed', showAgrees: false } as const;
    const sellers = await api.db
      .select({ sellerId: sellerAccounts.id })
      .from(sellerAccounts)
      .limit(300);
    await api.db
      .insert(booths)
      .values(sellers.map((seller, index) => ({ ...seller, ...claimed, tableNumber: `${index}` })));
    const [all, atShow] = [
      await timeOf('/v1/wants/matches', reader),
      await timeOf(`/v1/wants/matches?showId=${showId}`, reader),
    ];
    for (const { body } of [all, atShow]) {
      expect((JSON.parse(body) as { matches: object[] }).matches.length).toBeGreaterThan(40);
    }
    expect(Math.max(all.slowest, atShow.slowest)).toBeLessThan(LIMIT_MS);
  });

  it('shows the market, the sales and the feed as fast', async () => {
    const [sold] = await api.db
      .select({ cardId: publicSales.cardId })
      .from(publicSales)
      .where(ne(publicSales.cardId, popularCard))
      .limit(1);
    const [empty, late] = [await api.addCard(), await markAt(150_000)];
    const times: Record<string, number> = {};
    for (const cardId of [popularCard, sold?.cardId, empty]) {
      for (const url of [
        `/v1/cards/${cardId}/market`,
        `/v1/cards/${cardId}/comps?limit=100`,
        `/v1/cards/${cardId}/comps?grader=PSA&grade=9`,
        `/v1/listings?cardId=${cardId}`,
        `/v1/listings?cardId=${cardId}&grader=PSA&grade=10&sort=price_low`,
        `/v1/listings?cardId=${cardId}&raw=true&sort=newest`,
      ]) {
        times[url] = (await timeOf(url)).slowest;
      }
    }
    for (const url of ['/v1/feed', '/v1/feed?limit=100', `/v1/feed?limit=100&after=${late}`]) {
      times[url] = (await timeOf(url)).slowest;
    }
    expect(Math.max(...Object.values(times))).toBeLessThan(LIMIT_MS);

    const { body } = await timeOf(`/v1/cards/${popularCard}/market`);
    const { grades } = JSON.parse(body) as {
      grades: Record<'asks' | 'bids' | 'sales', { count: number }>[];
    };
    const sum = (part: 'asks' | 'bids' | 'sales') =>
      grades.reduce((total, grade) => total + grade[part].count, 0);
    expect(Math.min(sum('asks'), sum('bids'), sum('sales'))).toBeGreaterThan(1_500);
  });
});

/** The mark of a page of the feed after so many sales. */
async function markAt(offset: number): Promise<string> {
  const [sale] = await api.db
    .select({ id: publicSales.id })
    .from(publicSales)
    .orderBy(desc(publicSales.completedAt), desc(publicSales.id))
    .offset(offset)
    .limit(1);
  return sale?.id ?? '';
}
