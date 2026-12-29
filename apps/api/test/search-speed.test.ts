import { randomUUID } from 'node:crypto';

import {
  booths,
  cards,
  createDatabase,
  createPool,
  type Database,
  publicBooths,
  publicSales,
  sealedProducts,
  sellerAccounts,
} from '@app/db';
import { addMarketData, WEEKEND_MARKET } from '@app/db/testing';
import { and, desc, ne, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { loadListings } from '../src/listings.ts';
import { findPublicCard, hasCardWords, isPublic, listCards } from '../src/public-cards.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

/** PRD section 7, and what M3 has to pass (AGENTS.md section 11). */
const LIMIT_MS = 1_000;
let api: TestApi;
/** It has 2,000 listings, 2,000 bids and 5,000 sales. */
let popularCard: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  await addMarketData(api.database.owner, { ...WEEKEND_MARKET, boothsPerShow: 300 });
  const [card] = await api.database.query(`select id from app.cards order by id limit 1`);
  popularCard = String(card?.['id']);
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

describe(`with ${WEEKEND_MARKET.listings} listings`, () => {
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
    // Of the show with the most of them.
    const [booth] = await api.db
      .select({ id: publicBooths.id, showId: publicBooths.showId })
      .from(publicBooths)
      .orderBy(desc(sql`count(*) over (partition by ${publicBooths.showId})`), publicBooths.id)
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

  it('adds up the numbers of the owner as fast', async () => {
    const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
    for (const url of ['/business?days=90&zone=America/Chicago', '/operations']) {
      expect((await timeOf(`/v1/admin${url}`, admin)).slowest).toBeLessThan(LIMIT_MS);
    }
  });

  describe('reads no more than it needs', () => {
    let pool: Pool;
    beforeAll(() => {
      const options = { applicationName: 'test', onConnectionError: () => {} };
      pool = createPool({ ...api.database.config, poolMax: 1 }, options);
    });
    afterAll(() => pool.end());

    /** The blocks that Postgres reads for the first query. They are the same on every machine. */
    async function blocksOf(read: (db: Database) => Promise<unknown[]>): Promise<number> {
      const asked = vi.spyOn(pool, 'query');
      expect(await read(createDatabase(pool))).not.toHaveLength(0);
      const [query, values] = asked.mock.calls[0] ?? [];
      asked.mockRestore();
      const { text } = query as unknown as { text: string };
      const { rows: plans } = await pool.query<{
        'QUERY PLAN': [{ Plan: Record<string, number> }];
      }>(`explain (analyze, buffers, format json) ${text}`, values as unknown as unknown[]);
      const { Plan: plan } = plans[0]?.['QUERY PLAN'][0] ?? { Plan: {} };
      return (plan['Shared Hit Blocks'] ?? NaN) + (plan['Shared Read Blocks'] ?? NaN);
    }
    const cardsFor = (q?: string) => (db: Database) => listCards(db, { q, limit: 50 });

    it('and asks only of the cards on the page whether everyone may see them', async () => {
      expect(await blocksOf(cardsFor('psa 10'))).toBeLessThan(10_000);
      expect(await blocksOf(cardsFor('topps'))).toBeLessThan(10_000);
      expect(await blocksOf(cardsFor())).toBeLessThan(1_000);
    });

    /** Listings from everywhere, as many as fit on two pages. */
    async function pickListings(): Promise<string[]> {
      const found = await api.database.query(
        'select item_id as id from app.listings order by md5(item_id::text) limit 100',
      );
      return found.map(({ id }) => String(id));
    }

    it('and looks for the next show of a seller only for what is kept for it', async () => {
      const itemIds = await pickListings();
      expect(await blocksOf((db) => loadListings(db, itemIds))).toBeLessThan(8_000);
    });

    it('also when a query with a name was planned before anyone knew what is asked', async () => {
      const itemIds = await pickListings();
      const reads: ((db: Database) => Promise<unknown[]>)[] = [
        (db) => loadListings(db, itemIds),
        async (db) => [await findPublicCard(db, popularCard)],
      ];
      for (const read of reads) {
        await pool.query('set plan_cache_mode = force_custom_plan');
        const known = await blocksOf(read);
        await pool.query('set plan_cache_mode = force_generic_plan');
        expect(await blocksOf(read)).toBeLessThan(known * 1.5 + 10);
      }
    });
  });

  it('finds cards for 20 sellers at once', async () => {
    const sellers = await Promise.all(Array.from({ length: 20 }, () => api.addPerson()));
    let fastest = Infinity;
    // Other tests run at the same time, and they can only make it slower.
    for (let run = 0; run < 3; run += 1) {
      const start = performance.now();
      const answers = await Promise.all(
        sellers.map((seller) => api.call(seller, 'GET', '/v1/cards?q=psa%2010')),
      );
      const isFine = answers.every(({ statusCode }) => statusCode === 200);
      if (isFine) fastest = Math.min(fastest, performance.now() - start);
    }
    expect(fastest).toBeLessThan(3_000);
  });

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
    const boxId = await sellBoxes(5_000);
    const [empty, late] = [await api.addCard(), await markAt(150_000)];
    const times: Record<string, number> = {};
    for (const cardId of [popularCard, sold?.cardId, empty]) {
      for (const url of [
        `/v1/cards/${cardId}/market`,
        `/v1/cards/${cardId}/comps?limit=100`,
        `/v1/cards/${cardId}/comps?grader=PSA&grade=9`,
        `/v1/cards/${cardId}/sales-history?range=1y&grader=PSA&grade=9`,
        `/v1/cards/${cardId}/sales-history?range=1y&raw=true`,
        `/v1/listings?cardId=${cardId}`,
        `/v1/listings?cardId=${cardId}&grader=PSA&grade=10&sort=price_low`,
        `/v1/listings?cardId=${cardId}&raw=true&sort=newest`,
      ]) {
        times[url] = (await timeOf(url)).slowest;
      }
    }
    for (const url of [
      `/v1/boxes/${boxId}/sales-history?range=1y`,
      '/v1/feed',
      '/v1/feed?limit=100',
      `/v1/feed?limit=100&after=${late}`,
    ]) {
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

  it('knows the earlier prices as fast when one popular card was sold again and again', async () => {
    await api.database.query(
      `update app.sales set completed_at = now() + interval '30 days' where id in (
         select id from app.public_sales where card_id = $1 and grader = 'PSA' and grade = '10'
         order by sold_at desc limit 100)`,
      [popularCard],
    );
    const { slowest, body } = await timeOf('/v1/feed?limit=100');
    const { sales, showBar } = JSON.parse(body) as {
      sales: { card: { id: string } | null; earlierCents: number | null }[];
      showBar: boolean;
    };
    const known = sales.filter((sale) => sale.card?.id === popularCard && sale.earlierCents);
    expect([known.length, showBar]).toEqual([100, true]);
    expect(slowest).toBeLessThan(LIMIT_MS);
  });
});

/** A box with so many sales. The market has none of a box, so it takes them from other cards. */
async function sellBoxes(count: number): Promise<string> {
  const id = randomUUID();
  const name = { sport: 'baseball', brand: 'Topps', year: '2024', name: 'Chrome' } as const;
  await api.db
    .insert(sealedProducts)
    .values({ ...name, id, boxType: 'blaster', searchWords: [], source: 'test list' });
  await api.database.query(
    `update app.items set card_id = null, sealed_product_id = $1 where id in (
       select i.id from app.items i join app.sales s on s.item_id = i.id
       where i.card_id <> $2 and i.grader is null limit $3)`,
    [id, popularCard, count],
  );
  return id;
}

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
