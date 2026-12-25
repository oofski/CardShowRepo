import { publicBooths } from '@app/db';
import { addSampleData } from '@app/db/testing';
import { desc } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { startTestApi, type TestApi } from './test-api.ts';

/** PRD section 7, and what M3 has to pass (AGENTS.md section 11). */
const LIMIT_MS = 1_000;
const LISTINGS = 100_000;

let api: TestApi;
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
}, 180_000);
afterAll(() => api.close());

/** The slowest of three times, as someone waits for it. */
async function timeOf(url: string) {
  let slowest = 0;
  let body = '';
  for (let run = 0; run < 3; run += 1) {
    const start = performance.now();
    const response = await api.call(undefined, 'GET', url);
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
});
