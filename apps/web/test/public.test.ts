import { execFile } from 'node:child_process';
import { once } from 'node:events';
import {
  Agent,
  createServer,
  get,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';

import { hashKey, InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import { createQueries } from '../src/api/queries.ts';
import { fill, type FirstPage } from '../src/first-page.ts';
import { collectionTitle } from '../src/screens/collection/words.ts';
import { HEAVY_AT_ONCE, IN_A_CROWD, SILENT_MS } from '../src/server/connections.ts';
import { handOver } from '../src/server/hand-over.ts';
import type { Found } from '../src/server/reader.ts';
import { pretendBrowser } from './browser.ts';

const legal = { terms: [] as string[], privacy: [] as string[] };
vi.mock('../src/server/legal.ts', () => ({ readLegal: () => legal, legalFolder: () => '' }));

const found = <T>(data: T, age = 0): Found<T> => ({
  state: 'found',
  data,
  askedAt: Date.now() - age,
});

const listing: Answer<'GET /v1/listings'>['listings'][number] = {
  id: 'item-1',
  visibility: 'live',
  card: null,
  sealedProduct: null,
  slab: null,
  serial: null,
  price: { state: 'amount', cents: 42_000 },
  currency: 'USD',
  ships: false,
  isOnHold: false,
  seller: { handle: 'northside', displayName: 'Northside Cards' },
  booths: [],
  photo: null,
};
const list = {
  listings: [listing],
  total: { count: 1, isMore: false },
  corrections: [],
  next: null,
};
const market: Answer<'GET /v1/cards/{cardId}/market'> = {
  card: null,
  sealedProduct: null,
  currency: 'USD',
  bidsShownAt: '2027-01-02T10:00:00Z',
  grades: [
    {
      slab: { grader: 'PSA', grade: '10' },
      asks: { count: 1, lowestCents: 42_000 },
      bids: {
        count: 2,
        highest: [
          { amountCents: 40_000, bidder: { handle: 'jordan', displayName: 'Jordan Lee' } },
          { amountCents: 39_000, bidder: null },
        ],
      },
      sales: { count: 0, lastCents: null, lastSoldOn: null, typical: null },
    },
  ],
};

describe('what the web server hands to the app', () => {
  const copies = { query: { cardId: 'c-1', limit: 24 } };
  const path = { path: { cardId: 'c-1' } };

  it('says nothing about a seller or a bidder, and the kept answer stays as it was', () => {
    const before = structuredClone({ list, market });
    const page = handOver('/cards/c-1', 'A card', [
      { route: 'GET /v1/cards/{cardId}/market', input: path, found: found(market), isOld: true },
      { route: 'GET /v1/listings', input: copies, found: found(list) },
    ]);
    expect(JSON.stringify(page)).not.toMatch(/northside|jordan|40000|39000/i);
    expect(page.answers).toEqual([
      {
        route: 'GET /v1/cards/{cardId}/market',
        input: path,
        isOld: true,
        data: {
          ...market,
          bidsShownAt: '',
          grades: [{ ...market.grades[0], bids: { count: 0, highest: [] } }],
        },
      },
      {
        route: 'GET /v1/listings',
        input: copies,
        isList: true,
        data: { ...list, listings: [{ ...listing, seller: { handle: '', displayName: '' } }] },
      },
    ]);
    expect({ list, market }).toEqual(before); // every visitor gets the same object
  });

  it.each([
    ['Casey Fox', "Casey Fox's collection"],
    ['Northside Cards', "Northside Cards' collection"],
    ['SLABS', "SLABS' collection"],
  ])('names the collection of %s as people write it', (name, title) => {
    expect(collectionTitle(name)).toBe(title);
  });

  it('says whose a collection is, because its owner shows it under that name', () => {
    const collection: Answer<'GET /v1/collections/{handle}'> = {
      owner: { handle: 'casey_fox', displayName: 'Casey Fox' },
      total: 0,
      cards: [],
      next: null,
    };
    const input = { path: { handle: 'casey_fox' } };
    const { answers } = handOver('/collections/casey_fox', "Casey Fox's collection", [
      { route: 'GET /v1/collections/{handle}', input, found: found(collection) },
    ]);
    expect(answers).toEqual([
      { route: 'GET /v1/collections/{handle}', input, isList: true, data: collection },
    ]);
  });

  it('is only what has arrived, as old as the oldest of it, and says when that was', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-01-02T10:00:04Z') });
    const page = handOver('/shows', 'Shows', [
      { route: 'GET /v1/shows', input: {}, found: found({ shows: [], next: null }, 4_000) },
      { route: 'GET /v1/listings', input: copies, found: found(list, 1_000) },
      { route: 'GET /v1/cards/{cardId}/market', input: path, found: { state: 'unknown' } },
    ]);
    vi.useRealTimers();
    expect(page).toMatchObject({
      path: '/shows',
      title: 'Shows',
      madeAt: 'Sat, 02 Jan 2027 10:00:04 GMT',
      age: 4_000,
    });
    expect(page.answers.map(({ route }) => route)).toEqual(['GET /v1/shows', 'GET /v1/listings']);
  });
});

describe('what the app takes from it', () => {
  beforeEach(() => {
    pretendBrowser();
    return () => {
      vi.unstubAllGlobals();
    };
  });

  // The app writes undefined for what it does not filter by, and that has to be the same question.
  const input = {
    query: { cardId: 'c-1', sealedProductId: undefined, grade: undefined, limit: 24 },
  };
  const page = (extra: Partial<FirstPage['answers'][number]>): FirstPage => ({
    path: '/cards/c-1',
    title: 'A card',
    madeAt: 'Sat, 02 Jan 2027 10:00:04 GMT',
    age: 3_000,
    answers: [
      {
        route: 'GET /v1/listings',
        input: { query: { cardId: 'c-1', limit: 24 } },
        data: list,
        ...extra,
      },
    ],
  });
  const key = ['GET /v1/listings', input];

  it('is the answer to its own question, as a list and as old as it is', () => {
    const queries = createQueries();
    fill(queries, page({ isList: true }), 1_000_000);
    expect(hashKey(key)).toBe(hashKey(queries.getQueryCache().getAll()[0]?.queryKey ?? []));
    expect(queries.getQueryState(key)).toMatchObject({
      data: { pages: [list], pageParams: [undefined] },
      dataUpdatedAt: 997_000,
      isInvalidated: false,
    });
  });

  it('is not asked again while it is new, and at once when it is only for the first look', async () => {
    for (const isOld of [undefined, true] as const) {
      const queries = createQueries();
      fill(queries, page(isOld ? { isOld } : {}), Date.now());
      const queryFn = vi.fn<() => Promise<typeof list>>(async () => list);
      const stop = new QueryObserver(queries, { queryKey: key, queryFn }).subscribe(() => {});
      expect(queryFn).toHaveBeenCalledTimes(isOld ? 1 : 0);
      stop();
    }
    const queries = createQueries();
    fill(queries, page({ isList: true }), Date.now());
    const queryFn = vi.fn<() => Promise<typeof list>>(async () => list);
    const stop = new InfiniteQueryObserver(queries, {
      queryKey: key,
      queryFn,
      initialPageParam: undefined,
      getNextPageParam: () => undefined,
    }).subscribe(() => {});
    expect(queryFn).not.toHaveBeenCalled();
    stop();
  });
});

/** As Next does it before the first request. */
async function startOurServer() {
  vi.stubEnv('APP_ENV', 'local');
  await import('../src/server/start.ts');
  vi.unstubAllEnvs();
}

it('in our web server a connection on which nothing moves ends after a minute, also one that is used again', async () => {
  await startOurServer();
  const limits: (number | undefined)[] = [];
  const server = createServer(({ socket }, response) => {
    limits.push(socket.timeout);
    response.end('ok');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  for (const _time of [1, 2]) {
    const [answer] = (await once(get({ port, agent }), 'response')) as [IncomingMessage];
    await once(answer.resume(), 'end');
  }
  expect(limits).toEqual([SILENT_MS, SILENT_MS]);
  agent.destroy();
  server.close();
});

// 200 phones that opened the app at once ended the server.
it('our web server packs only some answers at the same time, draws only some pages with their text, and refuses nobody', async () => {
  await startOurServer();
  const seen: IncomingMessage[] = [];
  const answers: ServerResponse[] = [];
  const server = createServer((request, response) => {
    seen.push(request);
    answers.push(response);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  /** Of so many who ask at the same moment, how many get a packed answer, and how many a page with its text. */
  const ask = async (count: number, path = '/cards/1') => {
    const before = seen.length;
    for (let n = 0; n < count; n += 1) {
      const headers = { 'accept-encoding': 'gzip' };
      get({ port, path, agent: false, headers }).on('error', () => {}); // whoever leaves gets one
    }
    await vi.waitFor(() => expect(seen).toHaveLength(before + count));
    const lines = seen.slice(before).map(({ headers }) => headers);
    return {
      packed: lines.filter((line) => line['accept-encoding'] === 'gzip').length,
      drawn: lines.filter((line) => line[IN_A_CROWD] === undefined).length,
    };
  };
  // Files keep no page from its text.
  expect(await ask(25, '/_next/static/chunks/a.js')).toEqual({ packed: 25, drawn: 25 });
  expect(await ask(25, '/site/slab-640.avif')).toEqual({ packed: 25, drawn: 25 });
  expect(await ask(HEAVY_AT_ONCE + 50)).toEqual({
    packed: HEAVY_AT_ONCE - 50,
    drawn: HEAVY_AT_ONCE,
  });
  expect(await ask(10)).toEqual({ packed: 0, drawn: 0 });

  // 120 of 310 are over, all files among them. Some have their answer, and the others did not wait for it.
  answers.splice(0, 60).forEach((answer) => answer.end('ok'));
  const gone = answers.splice(0, 60);
  gone.forEach(({ req }) => req.socket.destroy());
  await vi.waitFor(() => expect(gone.every(({ closed }) => closed)).toBe(true));
  expect(await ask(20)).toEqual({ packed: 10, drawn: 10 });
  server.closeAllConnections();
  server.close();
});

describe('the sitemap', () => {
  const appUrl = 'https://cards.example.com';
  let api: Server;
  let asked: string[];
  /** What the API says, by its address. Everything else hangs. */
  let answers: Record<string, unknown>;
  const show = (id: string) => ({ id, name: 'Dallas Card Show' });

  beforeEach(async () => {
    vi.resetModules(); // it is kept for as long as the server runs
    asked = [];
    answers = {
      '/v1/shows': { shows: [show('s-1'), show('s-2')], next: 'a b' },
      '/v1/shows?after=a%20b': { shows: [show('s-3')], next: null },
      '/v1/sitemap': { cards: ['c-1', 'c-2'], boxes: ['b-1'], collections: ['casey_fox'] },
    };
    api = createServer(({ url = '' }, response) => {
      asked.push(url);
      const answer = answers[url];
      if (answer === undefined) return;
      response.writeHead(answer === null ? 503 : 200).end(JSON.stringify(answer));
    }).listen(0, '127.0.0.1');
    await once(api, 'listening');
    vi.stubEnv('APP_ENV', 'local');
    vi.stubEnv('APP_URL', appUrl);
    vi.stubEnv('API_URL', `http://127.0.0.1:${(api.address() as AddressInfo).port}`);
    vi.stubEnv('WEBSITE', 'open');
    return () => {
      Object.assign(legal, { terms: [], privacy: [] });
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      api.closeAllConnections();
      api.close();
    };
  });
  const open = async () => (await import('../src/public/sitemap.ts')).sitemap;
  const read = async (sitemap: Awaited<ReturnType<typeof open>>) =>
    Array.from(
      new TextDecoder().decode(await sitemap()).matchAll(/<loc>(.*?)<\/loc>/g),
      ([, loc]) => loc?.replace(appUrl, ''),
    );

  it('has the website, then all shows, cards, boxes and collections, and the texts of the lawyer once they hold', async () => {
    const website = ['/', '/for-sellers', '/for-buyers', '/pricing', '/sign-up'];
    const app = ['/shows', '/shows/s-1', '/shows/s-2', '/shows/s-3', '/cards/c-1', '/cards/c-2'];
    const last = ['/boxes/b-1', '/collections/casey_fox'];
    expect(await read(await open())).toEqual([...website, ...app, ...last]);
    vi.resetModules();
    Object.assign(legal, { terms: ['2026-01-01'], privacy: ['2999-01-01'] });
    expect(await read(await open())).toEqual([...website, '/terms', ...app, ...last]);
  });

  it('has only the website while the app is coming soon, and then nobody asks the API', async () => {
    vi.stubEnv('WEBSITE', 'coming-soon');
    expect(await read(await open())).toEqual([
      '/',
      '/for-sellers',
      '/for-buyers',
      '/pricing',
      '/waitlist',
    ]);
    expect(asked).toEqual([]);
  });

  it('is made once in ten minutes for all who ask, and not kept when it did not work', async () => {
    const sitemap = await open();
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start);
    answers['/v1/sitemap'] = null;
    await expect(sitemap()).rejects.toThrow('The API answered 503');
    await vi.waitFor(() => expect(asked).toHaveLength(3)); // the list of shows still goes on

    asked = [];
    answers['/v1/sitemap'] = { cards: ['c-1'], boxes: [] };
    const all = await Promise.all(Array.from({ length: 50 }, sitemap));
    expect(new Set(all).size).toBe(1);
    expect(asked.toSorted()).toEqual(['/v1/shows', '/v1/shows?after=a%20b', '/v1/sitemap']);
    clock.mockReturnValue(start + 600_000);
    expect(await sitemap()).toBe(all[0]);
    clock.mockReturnValue(start + 600_001);
    expect(await sitemap()).not.toBe(all[0]);
  });

  it('waits ten seconds for the API, and no longer', async () => {
    const end = new AbortController();
    const patience = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(end.signal);
    delete answers['/v1/sitemap'];
    const sitemap = await open();
    const waiting = sitemap();
    end.abort(new Error('Too long'));
    await expect(waiting).rejects.toThrow('Too long');
    expect(patience).toHaveBeenCalledExactlyOnceWith(10_000);
  });

  it('is never longer than what a search engine reads', async () => {
    answers['/v1/sitemap'] = {
      cards: Array.from({ length: 50_000 }, (_, n) => `c-${n}`),
      boxes: [],
    };
    expect(await read(await open())).toHaveLength(50_000);
  });

  it('is the same bytes for everybody, and only a small part of them for whoever does not read', async () => {
    const { streamOf } = await import('../src/public/sitemap.ts');
    const bytes = crypto.getRandomValues(new Uint8Array(65_536)).toString();
    const all = new TextEncoder().encode(bytes);
    const parts: Uint8Array[] = [];
    for await (const part of streamOf(all)) parts.push(part);
    expect(new Set(parts.map(({ buffer }) => buffer))).toEqual(new Set([all.buffer]));
    expect(Math.max(...parts.map(({ length }) => length))).toBe(65_536);
    expect(Buffer.concat(parts).equals(all)).toBe(true);
  });
});

it('title and page see the same answer, also when the first one was none and the next would be good', async () => {
  let asked = 0;
  const api = createServer((_, response) => {
    asked += 1;
    response.writeHead(asked === 1 ? 500 : 200).end('{"shows":[],"next":null}');
  }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  const script = new URL('ask-twice.ts', import.meta.url).pathname;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--conditions=react-server', script],
    {
      env: {
        NODE_ENV: 'production',
        APP_ENV: 'local',
        API_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      },
    },
  );
  api.close();
  expect(stdout).toContain('"title unknown, page unknown"');
  expect(asked).toBe(1);
});
