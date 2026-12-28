import { once } from 'node:events';
import { Agent, createServer, get, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { hashKey, InfiniteQueryObserver, QueryObserver } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import { createQueries } from '../src/api/queries.ts';
import { fill, type FirstPage } from '../src/first-page.ts';
import { endSilentConnections, SILENT_MS } from '../src/server/connections.ts';
import { handOver } from '../src/server/hand-over.ts';
import type { Found } from '../src/server/reader.ts';
import { pretendBrowser } from './browser.ts';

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
    expect(JSON.stringify(page)).not.toMatch(/northside|jordan/i);
    expect(page.answers).toEqual([
      {
        route: 'GET /v1/cards/{cardId}/market',
        input: path,
        isOld: true,
        data: {
          ...market,
          grades: [
            {
              ...market.grades[0],
              bids: {
                count: 2,
                highest: [
                  { amountCents: 40_000, bidder: null },
                  { amountCents: 39_000, bidder: null },
                ],
              },
            },
          ],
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

  it('is only what has arrived, and as old as the oldest of it', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const page = handOver('/shows', 'Shows', [
      { route: 'GET /v1/shows', input: {}, found: found({ shows: [], next: null }, 4_000) },
      { route: 'GET /v1/listings', input: copies, found: found(list, 1_000) },
      { route: 'GET /v1/cards/{cardId}/market', input: path, found: { state: 'unknown' } },
    ]);
    vi.useRealTimers();
    expect(page).toMatchObject({ path: '/shows', title: 'Shows', age: 4_000 });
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

it('a connection on which nothing moves ends after a minute, also one that is used again', async () => {
  endSilentConnections();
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
