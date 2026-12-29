import { businessConfig } from '@app/config';
import { auditLog, ratings, sales, users } from '@app/db';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { loadRatings } from '../src/ratings.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, type Deal, dealTools, minutesFromNow, type SaleBody } from './test-deals.ts';

const { ratingMinutes } = businessConfig.windows;
let api: TestApi;
let deals: ReturnType<typeof dealTools>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
afterAll(() => api.close());

const rate = (who: Person, saleId: string, body: Record<string, unknown> = { stars: 5 }) =>
  deals.post(who, `/sales/${saleId}/rating`, body);
interface PublicRatings {
  average: number | null;
  count: number;
  ratings: { stars: number; comment: string | null; month: string }[];
  next: string | null;
}
const read = async ({ handle }: Person, query = '') =>
  api.call(undefined, 'GET', `/v1/sellers/${handle}/ratings${query}`);
const publicOf = async (who: Person) => (await read(who)).json<PublicRatings>();
/** As if the sale had been completed so many minutes ago. */
const completedAgo = ({ saleId }: Deal, minutes: number) =>
  api.db
    .update(sales)
    .set({ completedAt: minutesFromNow(-minutes) })
    .where(eq(sales.id, saleId));

describe('rating a sale', () => {
  it('shows neither side what the other said before both have rated', async () => {
    const { buyer, owner, staff, saleId } = await deals.addDeal('completed');
    const first = await rate(buyer, saleId, { stars: 2, comment: 'Slow, and badly packed' });
    expect([codeOf(first), first.headers['cache-control']]).toEqual(['201', 'no-store']);
    expect(first.json<SaleBody>().ratings).toMatchObject({
      yours: { stars: 2, comment: 'Slow, and badly packed' },
      theirs: null,
      hasOtherRated: false,
    });
    const before = (await deals.look(owner, saleId)).ratings;
    expect(before).toMatchObject({ yours: null, theirs: null, hasOtherRated: true });
    expect(JSON.stringify(before)).not.toMatch(/Slow|"stars"/);
    expect(await publicOf(owner)).toMatchObject({ average: null, count: 0, ratings: [] });

    // Everyone who works for the seller has one together.
    expect(codeOf(await rate(staff, saleId, { stars: 4 }))).toBe('201');
    expect(codeOf(await rate(owner, saleId, { stars: 1 }))).toBe('409 already_rated');
    expect((await deals.look(owner, saleId)).ratings).toMatchObject({
      yours: { stars: 4, comment: null },
      theirs: { stars: 2, comment: 'Slow, and badly packed' },
    });
    expect((await deals.look(buyer, saleId)).ratings).toMatchObject({ theirs: { stars: 4 } });
    expect(await publicOf(owner)).toMatchObject({ average: 2, count: 1 });
  });

  it('hides one that an admin took down, also from the person it is about', async () => {
    const { buyer, owner, saleId } = await deals.addDeal('completed');
    await rate(buyer, saleId, { stars: 1, comment: 'an insult' });
    await rate(owner, saleId, { stars: 4 });
    const ofBuyer = and(eq(ratings.saleId, saleId), eq(ratings.side, 'buyer'));
    await api.db.update(ratings).set({ removedAt: new Date() }).where(ofBuyer);
    const seen = (await deals.look(owner, saleId)).ratings;
    expect(seen).toMatchObject({ yours: { stars: 4 }, theirs: null });
    expect((await deals.look(buyer, saleId)).ratings).toMatchObject({ theirs: { stars: 4 } });
  });

  it('shows one after 14 days, when the other side says nothing', async () => {
    const deal = await deals.addDeal('completed');
    const { buyer, owner, saleId } = deal;
    await completedAgo(deal, ratingMinutes - 1);
    expect(codeOf(await rate(buyer, saleId, { stars: 1 }))).toBe('201');
    const [{ visibleAt } = {}] = await api.db
      .select()
      .from(ratings)
      .where(eq(ratings.saleId, saleId));
    expect(visibleAt?.getTime()).toBeGreaterThan(Date.now());
    expect(visibleAt?.getTime()).toBeLessThan(Date.now() + 60_000);
    expect((await publicOf(owner)).count).toBe(0);
    await completedAgo(deal, ratingMinutes);
    await api.db.update(ratings).set({ visibleAt: new Date() }).where(eq(ratings.saleId, saleId));
    expect((await publicOf(owner)).count).toBe(1);
    // Now that they can read it, they cannot take revenge.
    expect(codeOf(await rate(owner, saleId))).toBe('409 too_late');
  });

  it('is possible for 14 days, and not a minute longer', async () => {
    const [early, late] = [await deals.addDeal('completed'), await deals.addDeal('completed')];
    await completedAgo(early, ratingMinutes - 1);
    await completedAgo(late, ratingMinutes + 1);
    expect((await deals.look(early.buyer, early.saleId)).actions).toEqual(['rate']);
    expect((await deals.look(late.buyer, late.saleId)).actions).toEqual([]);
    expect(codeOf(await rate(early.buyer, early.saleId))).toBe('201');
    expect(codeOf(await rate(late.buyer, late.saleId))).toBe('409 too_late');
  });

  it('counts once, and the same again changes nothing', async () => {
    const { buyer, saleId } = await deals.addDeal('completed');
    const body = { stars: 3, comment: 'Fine' };
    expect(codeOf(await rate(buyer, saleId, body))).toBe('201');
    const before = [await api.db.select().from(ratings), await api.db.$count(auditLog)];
    expect(codeOf(await rate(buyer, saleId, body))).toBe('200');
    expect(codeOf(await rate(buyer, saleId, { ...body, stars: 5 }))).toBe('409 already_rated');
    expect(codeOf(await rate(buyer, saleId, { stars: 3 }))).toBe('409 already_rated');
    expect([await api.db.select().from(ratings), await api.db.$count(auditLog)]).toEqual(before);
  });

  it('is only for an online sale that is completed', async () => {
    for (const state of ['sold', 'shipped', 'delivered', 'refunded', 'cancelled'] as const) {
      const { buyer, saleId } = await deals.addDeal(state);
      expect(codeOf(await rate(buyer, saleId))).toBe('409 not_completed');
    }
    const { owner, itemId } = await deals.addDeal('refunded');
    await api.db.execute(sql`update app.items set sale_state = 'available' where id = ${itemId}`);
    const booth = await deals.post(owner, `/items/${itemId}/mark-sold`, {
      clientId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
      priceCents: 100,
      showId: null,
    });
    const { id } = booth.json<{ id: string }>();
    expect(codeOf(await rate(owner, id))).toBe('409 not_online');
  });

  it.each([{ stars: 0 }, { stars: 6 }, { stars: 4.5 }, { stars: 5, comment: 'x'.repeat(501) }, {}])(
    'refuses %j',
    async (body) => {
      const { buyer, saleId } = await deals.addDeal('completed');
      expect(codeOf(await rate(buyer, saleId, body))).toBe('400 invalid_request');
    },
  );
});

/** A rating that everyone can read, of someone who sells. */
async function addVisible(
  owner: Person,
  sellerId: string,
  stars: number,
  visibleAt: Date,
  comment: string | null = null,
) {
  const itemId = await api.addItem(sellerId);
  const { saleId, buyerId } = await api.addOnlineSale(itemId, { state: 'completed' });
  await api.db.insert(ratings).values({
    saleId,
    side: 'buyer',
    raterId: buyerId,
    rateeId: owner.id,
    stars,
    comment,
    visibleAt,
  });
  return { saleId, buyerId, itemId };
}

describe('what everyone reads about a seller', () => {
  it('is the average and the comments, and never who, what or on which day', async () => {
    const owner = await api.addPerson({}, { displayName: 'Rated Shop' });
    const sellerId = await api.addSeller(owner);
    const at = new Date('2026-03-31T23:59:58.123Z');
    const { saleId, buyerId, itemId } = await addVisible(owner, sellerId, 4, at, 'Great shop');
    await addVisible(owner, sellerId, 5, new Date('2026-05-02T10:00:00Z'));
    await addVisible(owner, sellerId, 5, new Date('2026-05-02T10:00:00Z')); // at the same moment
    await addVisible(owner, sellerId, 1, minutesFromNow(5), 'not visible yet');
    const removed = await addVisible(owner, sellerId, 1, at, 'an insult');
    await api.db
      .update(ratings)
      .set({ removedAt: new Date() })
      .where(eq(ratings.saleId, removed.saleId));

    const pages: string[] = [];
    const found: PublicRatings['ratings'] = [];
    for (let after = ''; ;) {
      const response = await read(owner, `?limit=1${after}`);
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
      const page = response.json<PublicRatings>();
      expect(page).toMatchObject({ average: 4.7, count: 3 });
      expect(Object.keys(page).toSorted()).toEqual([
        'average',
        'count',
        'hasCollection',
        'next',
        'ratings',
      ]);
      found.push(...page.ratings);
      const next = page.next ?? '';
      pages.push(response.body, Buffer.from(next, 'base64url').toString());
      if (page.next === null) break;
      after = `&after=${page.next}`;
    }
    // The id is only for a report. It is that of the rating, and not of the sale.
    const id = expect.any(String) as string;
    expect(found).toEqual([
      { id, stars: 5, comment: null, month: '2026-05' },
      { id, stars: 5, comment: null, month: '2026-05' },
      { id, stars: 4, comment: 'Great shop', month: '2026-03' },
    ]);
    const [buyer] = await api.db.select().from(users).where(eq(users.id, buyerId));
    const all = pages.join('\n');
    for (const secret of [
      saleId,
      itemId,
      buyerId,
      buyer?.handle ?? 'no handle',
      'Test Person',
      '2026-03-31',
      '2026-05-02',
      String(at.getTime()),
      'not visible yet',
      'an insult',
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it('cannot be compared with the list of another seller, which would tell the day', async () => {
    const [mine, other] = [await api.addPerson(), await api.addPerson()];
    const [mySeller, otherSeller] = [await api.addSeller(mine), await api.addSeller(other)];
    for (const day of [10, 20]) {
      await addVisible(mine, mySeller, 5, new Date(Date.UTC(2026, 2, day)));
    }
    await addVisible(other, otherSeller, 3, new Date(Date.UTC(2026, 2, 15)));
    const { next } = (await read(mine, '?limit=1')).json<PublicRatings>();
    expect((await read(mine, `?after=${next}`)).json<PublicRatings>().ratings).toHaveLength(1);
    expect((await read(other, `?after=${next}`)).json<PublicRatings>().ratings).toEqual([]);
  });

  it('goes on when an admin has just taken down the last one of a page', async () => {
    const [owner, admin] = [await api.addPerson(), await api.addPerson({}, { isAdmin: true })];
    const sellerId = await api.addSeller(owner);
    for (const stars of [1, 2, 3, 4]) {
      await addVisible(owner, sellerId, stars, new Date(Date.UTC(2026, 2, stars)));
    }
    const { next } = (await read(owner, '?limit=2')).json<PublicRatings>();
    const words = { reason: 'scam', note: 'An insult' };
    const removed = await api.call(admin, 'POST', `/v1/admin/ratings/${next}/removal`, words);
    expect(codeOf(removed)).toBe('201');
    const rest = (await read(owner, `?limit=2&after=${next}`)).json<PublicRatings>();
    expect(rest.ratings.map(({ stars }) => stars)).toEqual([2, 1]);
  });

  it('is on the page of a listing, and a rating as a buyer is not', async () => {
    const owner = await api.addPerson({}, { displayName: 'Buys and sells' });
    const sellerId = await api.addSeller(owner);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const seller = async () =>
      (await api.call(undefined, 'GET', `/v1/listings/${itemId}`)).json<{ seller: object }>()
        .seller;
    const about = { handle: owner.handle, displayName: 'Buys and sells', hasCollection: false };
    expect(await seller()).toEqual({ ...about, rating: null });

    // They bought something once, and that seller did not like them.
    const other = await deals.addDeal('completed', { buyerId: owner.id });
    await rate(other.owner, other.saleId, { stars: 1, comment: 'Never again' });
    await rate(owner, other.saleId, { stars: 5 });
    expect(await seller()).toEqual({ ...about, rating: null });
    expect(await publicOf(owner)).toMatchObject({ average: null, count: 0, ratings: [] });

    await addVisible(owner, sellerId, 4, new Date());
    await addVisible(owner, sellerId, 3, new Date());
    expect(await seller()).toEqual({ ...about, rating: { average: 3.5, count: 2 } });

    // For a seller who deals with them.
    const ids = [owner.id, other.owner.id, other.buyer.id];
    expect(await loadRatings(api.db, ids, 'buyer')).toEqual(
      new Map([[owner.id, { average: 1, count: 1 }]]),
    );
    expect(await loadRatings(api.db, ids, 'seller')).toEqual(
      new Map([
        [owner.id, { average: 3.5, count: 2 }],
        [other.owner.id, { average: 5, count: 1 }],
      ]),
    );
    expect(await loadRatings(api.db, [], 'seller')).toEqual(new Map());
  });

  it('is nothing for someone who does not sell, is suspended or does not exist', async () => {
    const [nobody, suspended] = [await api.addPerson(), await api.addPerson()];
    await api.addSeller(suspended);
    await deals.suspend(suspended);
    const answers = [
      await read(nobody),
      await read(suspended),
      await api.call(undefined, 'GET', '/v1/sellers/nobody_at_all/ratings'),
    ];
    expect(answers.map(codeOf)).toEqual(['404 not_found', '404 not_found', '404 not_found']);
  });
});

it('a comment is never in the history', async () => {
  const { buyer, saleId } = await deals.addDeal('completed');
  await rate(buyer, saleId, { stars: 5, comment: 'very hidden words' });
  const entries = await api.db.select().from(auditLog);
  expect(entries.some(({ action }) => action === 'rating.added')).toBe(true);
  expect(JSON.stringify(entries)).not.toContain('very hidden words');
});
