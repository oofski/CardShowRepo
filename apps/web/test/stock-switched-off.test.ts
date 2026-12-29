import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';

import type { Answer, Call } from '../src/api/call.ts';
import type { Entry } from '../src/offline/entries.ts';
import {
  addOf,
  disk,
  fakeDatabase,
  newPhone,
  phone,
  photoOf,
  pretendApi,
  pretendStorage,
  refusal,
  saleOf,
  sinceThisStart,
  switchOn,
} from './stock-phone.ts';

// The phone is switched off between any two things that it writes down. After the next start with a connection the API
// has everything once, and the list on the phone has the cards that nobody has sold.

vi.mock(import('../src/offline/database.ts'), async () => fakeDatabase as never);
vi.mock(import('../src/offline/start.tsx'), async () => ({ loadNewVersion: async () => true }));

type FullItem = Answer<'GET /v1/items/{itemId}'>;
const START = Date.parse('2026-12-27T18:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

const itemOf = (id: string, saleState: FullItem['saleState'] = 'available'): FullItem => ({
  id,
  sellerId: 'shop',
  card: null,
  sealedProduct: null,
  slab: null,
  serial: null,
  priceCents: 42_000,
  currency: 'USD',
  visibility: 'live',
  saleState,
  ships: false,
  inCollection: false,
  isShownInCollection: false,
  takesCollectionOffers: true,
  handedOverOfferId: null,
  photos: [],
  flags: [],
  removal: null,
  version: 1,
  createdAt: '2026-12-27T12:00:00Z',
  updatedAt: '2026-12-27T12:00:00Z',
});

/** An API that makes nothing twice, and hears nothing from a phone that is off. */
function pretendServer(first: FullItem[]) {
  const items = new Map(first.map((item) => [item.id, item]));
  /** What it has made, by the id that the phone has given it. */
  const made = new Map<string, { id: string }>();
  const once = <T extends { id: string }>(clientId: string, make: () => T): T => {
    const known = made.get(clientId) as T | undefined;
    if (known !== undefined) return known;
    const next = make();
    made.set(clientId, next);
    return next;
  };
  const refuseSold = (itemId: string) => {
    const state = items.get(itemId)?.saleState;
    return state !== 'available' && state !== 'reserved';
  };
  const answers: Parameters<typeof pretendApi>[0] = {
    'GET /v1/seller/booths': () => ({ booths: [], itemsWithoutShow: 0 }),
    'GET /v1/deals': () => ({ deals: [] }),
    'GET /v1/items': () => ({
      items: [...items.values()].filter(({ id }) => !refuseSold(id)),
      next: null,
    }),
    'GET /v1/items/{itemId}': ({ path }: { path: { itemId: string } }) => items.get(path.itemId),
    'POST /v1/items': ({ body }: { body: { clientId: string } }) =>
      once(body.clientId, () => {
        const item = itemOf(`item of ${body.clientId}`);
        items.set(item.id, item);
        return item;
      }),
    'POST /v1/items/{itemId}/mark-sold': ({
      path: { itemId },
      body: { clientId, priceCents },
    }: {
      path: { itemId: string };
      body: { clientId: string; priceCents: number };
    }) => {
      if (!made.has(clientId) && refuseSold(itemId)) return refusal(409, 'already_sold');
      return once(clientId, () => {
        items.set(itemId, itemOf(itemId, 'completed'));
        return { id: `sale of ${itemId}`, priceCents, heldFor: null };
      });
    },
    'POST /v1/items/{itemId}/photos': ({ path }: { path: { itemId: string } }) =>
      refuseSold(path.itemId)
        ? refusal(409, 'not_available')
        : { photo: { id: 'p' }, upload: { url: 'http://storage/p' } },
    'POST /v1/items/{itemId}/photos/{photoId}/uploaded': () => ({ id: 'p' }),
  };
  /** For one start of the phone. */
  const connect = (): Call => {
    const isOn = sinceThisStart();
    const { call } = pretendApi(answers);
    return ((...how: Parameters<Call>) => (isOn() ? call(...how) : new Promise(() => {}))) as Call;
  };
  return {
    connect,
    made: () => [...made.values()].map(({ id }) => id).toSorted(),
    sell: (itemId: string) => items.set(itemId, itemOf(itemId, 'completed')),
  };
}
type Server = ReturnType<typeof pretendServer>;

const onDisk = <T>(store: string) => [...(disk.get(store)?.values() ?? [])] as unknown as T[];
const listOnDisk = () =>
  onDisk<FullItem>('items')
    .map(({ id }) => id)
    .toSorted();

/** Switches the phone on. */
async function start(server: Server) {
  switchOn();
  vi.resetModules();
  const [copy, sending, store, { ApiError }] = await Promise.all([
    import('../src/offline/copy.ts'),
    import('../src/offline/sending.ts'),
    import('../src/offline/store.ts'),
    import('../src/api/call.ts'),
  ]);
  phone.ApiError = ApiError;
  const call = server.connect();
  store.subscribe(() => {});
  await store.look();
  await copy.openCopy(call, 'shop');
  return { ...copy, ...sending.createSender('sam', call, new QueryClient()) };
}

/** With a battery for so many writes, and then with a full one. Gives whether the first one was enough for everything. */
async function sendTwice(
  server: Server,
  entries: Entry[],
  writes: number,
  meanwhile = () => {},
): Promise<boolean> {
  newPhone('sam');
  vi.setSystemTime(START);
  await start(server); // it has a copy from now on
  meanwhile();
  disk.set('entries', new Map(entries.map((entry) => [entry.id, structuredClone(entry)])));
  disk.set('files', new Map(entries.map(({ id }) => [id, { id, bytes: new ArrayBuffer(3) }])));

  const { send } = await start(server);
  phone.writesLeft = writes;
  let isDone = false;
  send().then(
    () => (isDone = true),
    () => {},
  );
  await vi.waitUntil(() => isDone || phone.writesLeft === 0);
  const wasEnough = phone.writesLeft > 0;

  const next = await start(server);
  await next.send();
  await vi.advanceTimersByTimeAsync(1_000); // the list is loaded again in the background
  // What the person sees now, and after one more start.
  const list = next.presentCopy().items.map(({ id }) => id);
  expect({ writes, list: list.toSorted() }).toEqual({ writes, list: listOnDisk() });
  return wasEnough;
}

beforeEach(() => {
  pretendStorage(() => new Response());
});

test('what has arrived is in the list or gone from it, whenever the phone was switched off', async () => {
  const [card, second] = [addOf(), addOf()];
  const entries = [
    card,
    photoOf({ addId: card.id }),
    second,
    saleOf({ addId: second.id }),
    saleOf({ itemId: 'sold here' }),
    photoOf({ itemId: 'stays' }),
  ];
  const [first, other] = [`item of ${card.id}`, `item of ${second.id}`];
  for (let writes = 0, isOver = false; !isOver; writes += 1) {
    const server = pretendServer([itemOf('stays'), itemOf('sold here')]);
    isOver = await sendTwice(server, entries, writes);
    const states = onDisk<Entry>('entries').map(({ state }) => state);
    expect({ writes, made: server.made(), states, list: listOnDisk() }).toEqual({
      writes,
      made: [first, other, `sale of ${other}`, 'sale of sold here'].toSorted(),
      states: entries.map(() => 'done'),
      list: [first, 'stays'].toSorted(),
    });
  }
});

test.each([
  ['sale', saleOf({ itemId: 'sold' })],
  ['photo', photoOf({ itemId: 'sold' })],
])('a colleague has sold it: after the %s it is gone from the list, too', async (_, entry) => {
  for (let writes = 0, isOver = false; !isOver; writes += 1) {
    const server = pretendServer([itemOf('stays'), itemOf('sold')]);
    isOver = await sendTwice(server, [entry], writes, () => server.sell('sold'));
    expect({ writes, list: listOnDisk() }).toEqual({ writes, list: ['stays'] });
  }
});
