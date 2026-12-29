import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';

import type { Call, CallOptions, Route } from '../src/api/call.ts';
import type { Auth } from '../src/auth/session.ts';
import type { Entry, SaleEntry } from '../src/offline/entries.ts';
import type { AppSettings } from '../src/server/settings.ts';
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
} from './stock-phone.ts';

vi.mock(import('../src/offline/database.ts'), async () => fakeDatabase as never);
const { mustReload, loadNewVersion } = vi.hoisted(() => ({
  mustReload: vi.fn<() => void>(),
  loadNewVersion: vi.fn<() => Promise<boolean>>(),
}));
vi.mock(import('../src/offline/copy.ts'), async () => ({
  putItem: async () => {},
  dropItem: async () => {},
  mustReload,
}));
vi.mock(import('../src/offline/start.tsx'), async () => ({ loadNewVersion }));

/** What the pages know from the API. */
const KNOWN = [
  'GET /v1/deals',
  'GET /v1/listings',
  'GET /v1/me',
  'GET /v1/seller/bids',
  'GET /v1/seller/pnl/items',
  'GET /v1/subscriptions',
];
let queries: QueryClient;
/** Which of it the pages have to load again. */
async function outOfDate(): Promise<string[]> {
  await vi.advanceTimersByTimeAsync(0); // nobody waits for the pages
  return KNOWN.filter((route) => queries.getQueryState([route, {}])?.isInvalidated);
}

/** One tab of the app: its modules, with nothing in their memory. */
async function openTab() {
  vi.resetModules();
  const [waiting, sending, store, { ApiError }] = await Promise.all([
    import('../src/offline/waiting.ts'),
    import('../src/offline/sending.ts'),
    import('../src/offline/store.ts'),
    import('../src/api/call.ts'),
  ]);
  phone.ApiError = ApiError;
  store.subscribe(() => {});
  const createSender = (userId: string, call: Call) => sending.createSender(userId, call, queries);
  return { ...waiting, ...sending, ...store, createSender };
}
const START = Date.parse('2026-12-27T18:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  newPhone('sam');
  vi.clearAllMocks();
  queries = new QueryClient();
  for (const route of KNOWN) queries.setQueryData([route, {}], 'known');
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

const PHOTOS = 'POST /v1/items/{itemId}/photos';
const UPLOADED = 'POST /v1/items/{itemId}/photos/{photoId}/uploaded';
const SOLD = 'POST /v1/items/{itemId}/mark-sold';
const kept = (id: string) => disk.get('entries')?.get(id) as unknown as Entry | undefined;
const yes = (priceCents: number) => ({ id: 'sale', priceCents, heldFor: null });
const cheaper = (entry: Entry): Entry =>
  entry.kind === 'sale' ? { ...entry, body: { ...entry.body, priceCents: 40_000 } } : entry;

test('a phone that is full says so, and nothing is pretended', async () => {
  const { keep, readUnsent } = await openTab();
  phone.isFull = true;
  const sale = saleOf({ itemId: 'a' });
  await expect(keep(sale)).rejects.toThrow('No room');
  await expect(readUnsent('sam')).resolves.toEqual([]);
});

test('a phone that does not answer at the start is asked again, or nothing would ever go out', async () => {
  const sale = saleOf({ itemId: 'a' });
  disk.set('entries', new Map([[sale.id, sale]]));
  phone.isAsleep = true;
  const { presentEntries } = await openTab();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(presentEntries()).toEqual([]);
  phone.isAsleep = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(presentEntries()).toEqual([sale]);
});

test('a second tap does not keep it twice, nor as it was before it was sent', async () => {
  const { keep, readUnsent } = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await keep(sale);
  disk.get('entries')?.set(sale.id, { ...sale, state: 'done' } as never);
  await keep(sale);
  await expect(readUnsent('sam')).resolves.toEqual([]);
});

test('without a connection nothing becomes unclear, and a mistake can be corrected', async () => {
  const tab = await openTab();
  const api = pretendApi({ 'GET /v1/settings': () => refusal(0) });
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(api.routes()).toEqual(['GET /v1/settings']);
  await expect(tab.changeEntry(sale.id, cheaper)).resolves.toBe(true);
  expect(kept(sale.id)).toMatchObject({ isUnclear: false, body: { priceCents: 40_000 } });
});

test('a page of the hall that says yes to everything is not our API', async () => {
  const tab = await openTab();
  const api = pretendApi({ 'GET /v1/settings': () => ({}), [SOLD]: () => ({}) });
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(api.routes()).not.toContain(SOLD);
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: false });
});

test('a lost answer: nobody can change the sale, the same one goes out again, and the price of the API counts', async () => {
  const tab = await openTab();
  const api = pretendApi({ [SOLD]: (_, count) => (count === 1 ? refusal(0) : yes(38_000)) });
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: true });
  await expect(tab.changeEntry(sale.id, cheaper)).resolves.toBe(false);
  await expect(tab.changeEntry(sale.id, 'delete')).resolves.toBe(false);

  await sender.send();
  expect(api.asked).toHaveLength(2); // not before its time
  vi.advanceTimersByTime(5_000);
  await sender.send();
  const [first, second] = api.asked.filter(({ route }) => route === SOLD);
  expect(second).toEqual(first);
  expect(first?.input).toEqual({
    path: { itemId: 'a' },
    body: { ...sale.body, clientId: sale.id },
  });
  expect(kept(sale.id)).toMatchObject({ state: 'done', isUnclear: false });
});

test('a change while the app looks for a connection goes out as it was changed', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  const api = pretendApi({
    'GET /v1/settings': async () => {
      await tab.changeEntry(sale.id, cheaper);
      return { onlinePayments: false };
    },
    [SOLD]: () => yes(40_000),
  });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(api.asked.at(-1)?.input).toMatchObject({ body: { priceCents: 40_000 } });
});

test('a change in another tab, in the moment before it goes out, goes out too', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  const api = pretendApi({
    'GET /v1/settings': () => {
      phone.afterRead = () => disk.get('entries')?.set(sale.id, cheaper(sale));
      return { onlinePayments: false };
    },
    [SOLD]: () => yes(40_000),
  });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(api.asked.at(-1)?.input).toMatchObject({ body: { priceCents: 40_000 } });
});

test('it is too late for a change as soon as the request goes out', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  let changes: boolean[] = [];
  const api = pretendApi({
    [SOLD]: async () => {
      changes = [await tab.changeEntry(sale.id, cheaper), await tab.changeEntry(sale.id, 'delete')];
      return yes(38_000);
    },
  });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(changes).toEqual([false, false]);
});

test('nothing goes out while somebody is changing it, and the others do', async () => {
  const tab = await openTab();
  const [sale, other] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  const api = pretendApi({ [SOLD]: () => yes(40_000) });
  await tab.keep(sale);
  await tab.keep(other);
  const sender = tab.createSender('sam', api.call);
  const release = tab.holdBack(sale.id);
  await sender.send();
  expect(kept(other.id)).toMatchObject({ state: 'done' });
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: false });
  await expect(tab.changeEntry(sale.id, cheaper)).resolves.toBe(true);
  release();
  await sender.send();
  expect(api.asked.at(-1)?.input).toMatchObject({ body: { priceCents: 40_000 } });
});

test('what is let go just when the sender is done goes out at once, and not after five seconds', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const sender = tab.createSender('sam', pretendApi({ [SOLD]: () => yes(38_000) }).call);
  const release = tab.holdBack(sale.id);
  const first = sender.send();
  release();
  await Promise.all([first, sender.send()]);
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
});

test('429 after a lost answer: it waits as long as the API says, and stays unclear', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  const api = pretendApi({
    [SOLD]: (_, count) =>
      count === 1 ? refusal(0) : count === 2 ? refusal(429, 'too_many_requests', 180_000) : yes(1),
  });
  await tab.keep(sale);
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  vi.advanceTimersByTime(5_000);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ isUnclear: true, tries: 0 });
  sender.forgetConnection(); // somebody has opened the app again
  vi.advanceTimersByTime(179_000);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ state: 'waiting' });
  vi.advanceTimersByTime(1_000);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
});

test('three errors of ours: it holds up nobody, needs the person, and is still unclear', async () => {
  const tab = await openTab();
  const [broken, good] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  const api = pretendApi({
    [SOLD]: ({ path }: { path: { itemId: string } }) =>
      path.itemId === 'a' ? refusal(500, 'internal_error') : yes(1),
  });
  await tab.keep(broken);
  await tab.keep(good);
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(good.id)).toMatchObject({ state: 'done' });
  for (const state of ['waiting', 'stuck']) {
    vi.advanceTimersByTime(5_000);
    await sender.send();
    expect(kept(broken.id)).toMatchObject({ state, isUnclear: true });
  }
  expect(kept(broken.id)).toMatchObject({ problem: { requestId: 'r' } });
  vi.advanceTimersByTime(60_000);
  const before = api.asked.length;
  await sender.send();
  expect(api.asked).toHaveLength(before);

  await tab.tryAgain(broken.id);
  expect(kept(broken.id)).toMatchObject({ state: 'waiting', tries: 0, isUnclear: true });
  expect(kept(broken.id)?.problem).toBeUndefined();
});

test('a clear no stays on the phone until the person has done something about it', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' }, { isUnclear: true });
  const api = pretendApi({ [SOLD]: () => refusal(409, 'already_sold') });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(kept(sale.id)).toMatchObject({
    state: 'stuck',
    isUnclear: false,
    problem: { status: 409, code: 'already_sold' },
  });
});

test.each([
  [409, 'already_sold'],
  [404, 'not_found'],
])(
  '%i %s: what this phone knows of its cards is wrong, so they are loaded again',
  async (status, code) => {
    const tab = await openTab();
    await tab.keep(saleOf({ itemId: 'a' }));
    await tab.createSender('sam', pretendApi({ [SOLD]: () => refusal(status, code) }).call).send();
    expect(mustReload).toHaveBeenCalledOnce();
  },
);

test.each([
  [403, 'forbidden'],
  [404, 'not_found'],
])(
  '%i %s: perhaps they do not work there any more, so the app asks who they are',
  async (status, code) => {
    const tab = await openTab();
    const sale = saleOf({ itemId: 'a' }, { isUnclear: true });
    await tab.keep(sale);
    await tab.createSender('sam', pretendApi({ [SOLD]: () => refusal(status, code) }).call).send();
    expect(await outOfDate()).toEqual(['GET /v1/me']);
    // The API refuses them before it looks for the sale, so nobody knows whether an earlier try has arrived.
    expect(kept(sale.id)).toMatchObject({ state: 'stuck', isUnclear: status === 403 });
  },
);

test('a version of the app that is too old loads the new one, and all of it stays', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const { call } = pretendApi({ [SOLD]: () => refusal(426, 'update_required') });
  await tab.createSender('sam', call).send();
  expect(loadNewVersion).toHaveBeenCalledOnce();
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: false });
});

test('a sale goes on when somebody closes the app at once, and a photo is too large for that', async () => {
  const tab = await openTab();
  const [sale, photo] = [saleOf({ itemId: 'a' }), photoOf({ itemId: 'b' })];
  await tab.keep(sale);
  await tab.keep(photo, bytes);
  const goesOn: Record<string, unknown> = {};
  const api = pretendApi({
    [SOLD]: () => yes(1),
    [PHOTOS]: () => place('p'),
    [UPLOADED]: () => ({ id: 'p' }),
  });
  // XMLHttpRequest ends with the page.
  const files = pretendStorage(() => new Response());
  const call = (async (route: Route, input: never, how: CallOptions) => {
    goesOn[route] = how.keepalive;
    return api.call(route, input);
  }) as Call;
  await tab.createSender('sam', call).send();
  expect(goesOn).toMatchObject({ [SOLD]: true, [PHOTOS]: true, [UPLOADED]: true });
  expect(files).toHaveLength(1);
});

test('after a sale the numbers on the pages are loaded again', async () => {
  const tab = await openTab();
  await tab.keep(saleOf({ itemId: 'a' }));
  await tab.createSender('sam', pretendApi({ [SOLD]: () => yes(1) }).call).send();
  expect(await outOfDate()).toEqual(KNOWN.filter((route) => route !== 'GET /v1/me'));
});

test('a new card can have a bid already, and changes nothing that others see', async () => {
  const tab = await openTab();
  await tab.keep(addOf());
  await tab.createSender('sam', pretendApi({ 'POST /v1/items': () => ({ id: 'a' }) }).call).send();
  expect(await outOfDate()).toEqual(['GET /v1/seller/bids']);
});

test('a phone that cannot read what waits says so, and keeps nobody from signing out', async () => {
  const sale = saleOf({ itemId: 'a' });
  disk.set('entries', new Map([[sale.id, sale]]));
  phone.isAsleep = true;
  const tab = await openTab();
  expect(tab.presentReading()).toBe('not yet');
  await vi.advanceTimersByTimeAsync(0);
  expect(tab.presentReading()).toBe('broken');
  await expect(tab.readUnsent('sam')).resolves.toEqual([]);
  phone.isAsleep = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(tab.presentReading()).toBe('done');
  expect(tab.presentEntries()).toEqual([sale]);
});

test('a sale whose offer and show are gone is sent at once without them', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  const api = pretendApi({
    [SOLD]: ({ body }: { body: SaleEntry['body'] }) =>
      body.offerId !== undefined
        ? refusal(409, 'no_such_offer')
        : body.showId !== null
          ? refusal(409, 'no_such_show')
          : yes(38_000),
  });
  await tab.keep(sale);
  await tab.createSender('sam', api.call).send();
  expect(kept(sale.id)).toMatchObject({
    state: 'done',
    notes: ['no_such_offer', 'no_such_show'],
    body: { showId: null, priceCents: 38_000, soldAt: sale.body.soldAt },
  });
});

test.each([
  ['a locked account', () => refusal(403, 'account_suspended')],
  ['a sign-in that has ended', () => refusal(401, 'sign_in_required')],
])('%s stops everything, and all of it stays', async (_, answer) => {
  const tab = await openTab();
  const [card, sale] = [addOf(), saleOf({ itemId: 'a' }, { isUnclear: true })];
  const api = pretendApi({ 'POST /v1/items': answer, [SOLD]: answer });
  await tab.keep(card);
  await tab.keep(sale);
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  await sender.send();
  expect(api.routes()).toEqual(['GET /v1/settings', SOLD]);
  expect(kept(card.id)).toMatchObject({ state: 'waiting', isUnclear: false });
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: true });
});

test('a new card gets its id from the answer, and then its sale goes out with it', async () => {
  const tab = await openTab();
  const card = addOf({ body: { priceCents: 42_000, costCents: 30_000 } });
  const sale = saleOf({ addId: card.id });
  const api = pretendApi({
    'POST /v1/items': () => ({ id: 'new' }),
    [SOLD]: () => yes(38_000),
  });
  await tab.keep(sale);
  await tab.keep(card);
  await tab.createSender('sam', api.call).send();
  expect(api.asked.slice(1)).toMatchObject([
    {
      input: {
        body: { clientId: card.id, sellerId: 'shop', priceCents: 42_000, costCents: 30_000 },
      },
    },
    { input: { path: { itemId: 'new' } } },
  ]);
  expect(kept(card.id)).toMatchObject({ state: 'done', itemId: 'new' });
});

test('the first card of a collection goes out without a shop and a price, and is the same after a lost answer', async () => {
  const tab = await openTab();
  // Nobody knows the id of a shop, because there is none.
  const card = addOf({
    sellerId: '',
    isForCollection: true,
    body: { serial: '4/25', priceCents: 42_000, costCents: 30_000, ships: true },
  });
  const api = pretendApi({
    'POST /v1/me/collection': (_, tries) => (tries === 1 ? refusal(0) : { id: 'new' }),
  });
  await tab.keep(card);
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(card.id)).toMatchObject({ state: 'waiting', isUnclear: true });
  await vi.advanceTimersByTimeAsync(60_000);
  await sender.send();
  const sent = api.asked.filter(({ route }) => route !== 'GET /v1/settings');
  const once = {
    route: 'POST /v1/me/collection',
    input: { body: { serial: '4/25', clientId: card.id } },
  };
  expect(sent).toEqual([once, once]);
  expect(kept(card.id)).toMatchObject({ state: 'done', itemId: 'new' });
  // The person has a collection now, and that is all that is new.
  expect(await outOfDate()).toEqual(['GET /v1/me']);
});

test('nothing of somebody else goes out or is shown', async () => {
  const tab = await openTab();
  await tab.keep(saleOf({ itemId: 'a' }, { userId: 'kim' }));
  const api = pretendApi({ [SOLD]: () => yes(1) });
  await tab.createSender('sam', api.call).send();
  expect(api.asked).toEqual([]);
  await expect(tab.readUnsent('sam')).resolves.toEqual([]);
  await expect(tab.readUnsent('kim')).resolves.toHaveLength(1);
});

test('somebody else signs in while a sale is on its way out: it does not go in their name', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  let present = 'sam';
  const auth = {
    read: () => ({ userId: present }),
    token: async () => {
      if (tokens.length === 1) present = 'kim'; // in another tab, between the question and the sale
      tokens.push(present);
      return `token of ${present}`;
    },
  } as unknown as Auth; // startSending() uses no more of it
  const tokens: string[] = [];
  const sent: { path: string; bearer: string | undefined }[] = [];
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal('removeEventListener', () => {});
  vi.stubGlobal('fetch', async (url: URL, { headers }: { headers: Record<string, string> }) => {
    sent.push({ path: url.pathname, bearer: headers['authorization'] });
    if (url.pathname === '/v1/settings') return Response.json({ onlinePayments: false });
    const error = { code: 'sign_in_required', message: '', requestId: '' };
    return headers['authorization'] === undefined
      ? Response.json({ error }, { status: 401 })
      : Response.json(yes(38_000));
  });
  const stop = tab.startSending({ app: { apiUrl: 'http://api' } as AppSettings, auth }, queries);
  await tab.sendNow();
  expect(sent).toEqual([
    { path: '/v1/settings', bearer: 'Bearer token of sam' },
    { path: '/v1/items/a/mark-sold', bearer: undefined },
  ]);
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', userId: 'sam' });
  stop();
});

test('the owner has signed out on all phones: the sign-in is forgotten, and what waits stays', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  let person: { userId: string } | undefined = { userId: 'sam' };
  const auth = {
    read: () => person,
    token: async (refused?: string, isOver?: boolean) => {
      if (refused !== undefined && isOver) person = undefined;
      return person && 'a token';
    },
  } as unknown as Auth;
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal('removeEventListener', () => {});
  const details = [{ path: '/authorization', issue: 'signed_out' }];
  const error = { code: 'sign_in_required', message: '', requestId: '', details };
  const ask = vi.fn<() => Promise<Response>>(async () => Response.json({ error }, { status: 401 }));
  vi.stubGlobal('fetch', ask);
  const stop = tab.startSending({ app: { apiUrl: 'http://api' } as AppSettings, auth }, queries);
  await tab.sendNow();
  expect(person).toBeUndefined();
  expect(ask).toHaveBeenCalledOnce();
  expect(kept(sale.id)).toMatchObject({ state: 'waiting' });
  stop();
});

test('somebody else has signed in, and this page has not noticed it yet: it asks for nothing', async () => {
  const tab = await openTab();
  await tab.keep(saleOf({ itemId: 'a' }));
  let present = 'sam';
  const auth = {
    read: () => ({ userId: present }),
    token: async () => 'a token',
  } as unknown as Auth;
  const page = { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} };
  vi.stubGlobal('document', page);
  vi.stubGlobal('removeEventListener', () => {});
  const ask = vi.fn<() => Promise<Response>>(async () => Response.json({ onlinePayments: false }));
  vi.stubGlobal('fetch', ask);
  const stop = tab.startSending({ app: { apiUrl: 'http://api' } as AppSettings, auth }, queries);
  present = 'kim';
  page.visibilityState = 'visible';
  await vi.advanceTimersByTimeAsync(20_000);
  await tab.sendNow();
  stop();
  expect(ask).not.toHaveBeenCalled();
});

test('two tabs: what one has finished stays, whatever the other one hears afterwards', async () => {
  const slowTab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await slowTab.keep(sale);
  const answer = Promise.withResolvers<unknown>();
  const slow = pretendApi({ [SOLD]: () => answer.promise });
  const sleeping = slowTab.createSender('sam', slow.call).send();
  await vi.waitUntil(() => slow.routes().includes(SOLD));

  const tab = await openTab();
  await tab.look();
  await tab.createSender('sam', pretendApi({ [SOLD]: () => yes(38_000) }).call).send();
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
  answer.resolve(refusal(0));
  await sleeping;
  expect(kept(sale.id)).toMatchObject({ state: 'done', isUnclear: false });
});

// ---- Photos

const bytes = new Uint8Array([1, 2, 3]).buffer;
const place = (id: string) => ({ photo: { id }, upload: { url: `http://storage/${id}` } });
const refused = (code: string) => Response.json({ code }, { status: 400 });

test('a photo goes on where it was: the place, the file, the word that it is there', async () => {
  const tab = await openTab();
  const corners: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [9, 0],
    [9, 9],
    [0, 9],
  ];
  const photo = photoOf({ itemId: 'a' }, { corners });
  await tab.keep(photo, bytes);
  let isThere = true;
  const api = pretendApi({
    'GET /v1/settings': () => (isThere ? { onlinePayments: false } : refusal(0)),
    [PHOTOS]: () => place('p1'),
    [UPLOADED]: (_, count) => (count === 1 ? refusal(0) : { id: 'p1' }),
  });
  const puts = pretendStorage((_, count) => {
    isThere = count > 1;
    return count === 1 ? 'nothing' : refused('KeyAlreadyExists'); // the first one has arrived all the same
  });
  const sender = tab.createSender('sam', api.call);
  vi.advanceTimersByTime(1);
  await sender.send();
  expect(kept(photo.id)).toMatchObject({ photoId: 'p1', url: 'http://storage/p1' });
  isThere = true;
  for (let round = 0; round < 3; round += 1) {
    vi.advanceTimersByTime(5_000);
    await sender.send();
  }
  expect(puts).toEqual(['http://storage/p1', 'http://storage/p1']);
  expect(api.routes().filter((route) => route !== 'GET /v1/settings')).toEqual([
    PHOTOS,
    UPLOADED,
    UPLOADED,
  ]);
  expect(api.asked.at(-1)?.input).toEqual({
    path: { itemId: 'a', photoId: 'p1' },
    body: { corners },
  });
  expect(kept(photo.id)).toMatchObject({ state: 'done' });
  expect(disk.get('files')?.size).toBe(0);
});

test('a link that is too old, and a place that is gone, get a new one', async () => {
  const tab = await openTab();
  const old = photoOf({ itemId: 'a' }, { photoId: 'old', url: 'http://storage/old', urlUntil: 1 });
  const expired = { photoId: 'p0', url: 'http://storage/p0', urlUntil: START + 9e6 };
  const refusedLink = photoOf({ itemId: 'b' }, expired);
  const gone = photoOf({ itemId: 'c' }, { ...expired, isUploaded: true });
  for (const photo of [old, refusedLink, gone]) await tab.keep(photo, bytes);
  const api = pretendApi({
    [PHOTOS]: (_, count) => place(`new${count}`),
    [UPLOADED]: ({ path }: { path: { photoId: string } }) =>
      path.photoId.startsWith('new') ? { id: path.photoId } : refusal(404, 'not_found'),
  });
  const puts = pretendStorage((url) =>
    url.includes('new') ? new Response() : refused('InvalidJWT'),
  );
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  vi.advanceTimersByTime(5_000);
  await sender.send();
  expect(puts.filter((url) => url.includes('new'))).toHaveLength(3);
  expect(puts).not.toContain('http://storage/old');
  for (const { id } of [old, refusedLink, gone]) {
    expect(kept(id)).toMatchObject({ state: 'done' });
  }
});

test('ten failures while the API is there need the person, and none counts without a connection', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' });
  await tab.keep(photo, bytes);
  let isThere = true;
  const api = pretendApi({
    'GET /v1/settings': () => (isThere ? { onlinePayments: false } : refusal(0)),
    [PHOTOS]: () => place('p'),
  });
  pretendStorage(() => {
    vi.advanceTimersByTime(10_000); // longer than we trust the last answer
    return 'nothing';
  });
  const sender = tab.createSender('sam', api.call);
  const tryOnce = async () => {
    await sender.send();
    vi.advanceTimersByTime(5_000);
  };
  await tryOnce();
  expect(kept(photo.id)).toMatchObject({ tries: 1, isUnclear: false });
  // The connection goes while the file is on its way.
  pretendStorage(() => {
    isThere = false;
    vi.advanceTimersByTime(10_000);
    return 'nothing';
  });
  for (let round = 0; round < 12; round += 1) {
    isThere = true;
    await tryOnce();
  }
  expect(kept(photo.id)).toMatchObject({ tries: 1, state: 'waiting' });
  isThere = true;
  pretendStorage(() => new Response('', { status: 503 }));
  for (let round = 0; round < 9; round += 1) await tryOnce();
  expect(kept(photo.id)).toMatchObject({ tries: 10, state: 'stuck' });
  expect(disk.get('files')?.size).toBe(1); // it can be tried again
});

test('no photo goes while a sale of its card waits, and afterwards nobody needs it', async () => {
  const tab = await openTab();
  const [photo, other] = [photoOf({ itemId: 'a' }), photoOf({ itemId: 'b' })];
  await tab.keep(photo, bytes);
  await tab.keep(other, bytes);
  await tab.keep(saleOf({ itemId: 'a' }));
  let count = 0;
  const api = pretendApi({
    [SOLD]: () => ((count += 1) === 1 ? refusal(503, 'unavailable') : yes(1)),
    [PHOTOS]: () => place('p'),
    [UPLOADED]: () => ({ id: 'p' }),
  });
  pretendStorage(() => new Response());
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(other.id)).toMatchObject({ state: 'done' });
  expect(kept(photo.id)).toMatchObject({ state: 'waiting' });
  vi.advanceTimersByTime(5_000);
  await sender.send();
  expect(kept(photo.id)).toBeUndefined();
  expect(disk.get('files')?.size).toBe(0);
});

test('a photo of a sold card goes, and one of a card on hold waits until the hold is over', async () => {
  const tab = await openTab();
  const [sold, held] = [photoOf({ itemId: 'sold' }), photoOf({ itemId: 'held' })];
  await tab.keep(sold, bytes);
  await tab.keep(held, bytes);
  let isHeld = true;
  const api = pretendApi({
    'GET /v1/items/{itemId}': ({ path }: { path: { itemId: string } }) => ({
      saleState: path.itemId === 'sold' ? 'completed' : 'reserved',
    }),
    [PHOTOS]: ({ path }: { path: { itemId: string } }) =>
      path.itemId === 'held' && !isHeld ? place('p') : refusal(409, 'not_available'),
    [UPLOADED]: () => ({ id: 'p' }),
  });
  pretendStorage(() => new Response());
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(sold.id)).toMatchObject({ state: 'done', notes: ['not_available'] });
  expect(kept(held.id)).toMatchObject({ state: 'waiting', isUnclear: false });
  expect([...(disk.get('files')?.keys() ?? [])]).toEqual([held.id]);
  isHeld = false;
  vi.advanceTimersByTime(60_000);
  await sender.send();
  expect(kept(held.id)).toMatchObject({ state: 'done' });
});

test('the hold ends just when a photo is refused: the photo stays, and goes out a minute later', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' });
  await tab.keep(photo, bytes);
  const api = pretendApi({
    'GET /v1/items/{itemId}': () => ({ saleState: 'available' }),
    [PHOTOS]: (_, count) => (count === 1 ? refusal(409, 'not_available') : place('p')),
    [UPLOADED]: () => ({ id: 'p' }),
  });
  pretendStorage(() => new Response());
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  expect(kept(photo.id)).toMatchObject({ state: 'waiting' });
  vi.advanceTimersByTime(60_000);
  await sender.send();
  expect(kept(photo.id)).toMatchObject({ state: 'done', photoId: 'p' });
});

test('200 photos under way: the next ones wait a minute, and sales do not', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' });
  const sale = saleOf({ itemId: 'b' });
  await tab.keep(photo, bytes);
  const api = pretendApi({
    [PHOTOS]: () => refusal(409, 'too_many_uploads'),
    [SOLD]: () => yes(1),
  });
  const sender = tab.createSender('sam', api.call);
  await sender.send();
  await tab.keep(sale);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
  expect(api.routes().filter((route) => route === PHOTOS)).toHaveLength(1);
  vi.advanceTimersByTime(60_000);
  await sender.send();
  expect(api.routes().filter((route) => route === PHOTOS)).toHaveLength(2);
});

test('a photo that the phone has lost is not sent for ever', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' });
  await tab.keep(photo);
  await tab.createSender('sam', pretendApi({ [PHOTOS]: () => place('p') }).call).send();
  expect(kept(photo.id)).toMatchObject({ state: 'stuck', problem: { code: 'photo_missing' } });
});

test('what a newer app keeps in here is neither shown nor sent nor deleted', async () => {
  const tab = await openTab();
  const newer = { ...saleOf({ itemId: 'a' }), kind: 'trade', later: true };
  const sale = { ...saleOf({ itemId: 'b' }), aNewField: 'stays' };
  disk.set('entries', new Map([newer, sale].map((one) => [one.id, one])));
  await expect(tab.readUnsent('sam')).resolves.toHaveLength(1);
  const api = pretendApi({ [SOLD]: () => yes(1) });
  await tab.changeEntry('nobody', 'delete');
  await tab.readEntries();
  await tab.keep(saleOf({ itemId: 'c' }));
  await tab.createSender('sam', api.call).send();
  await tab.forgetSent(undefined);
  expect([...(disk.get('entries')?.values() ?? [])]).toEqual([newer]);
});

test('whenDone: as soon as there is an answer, and after a while as it is then', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const early = tab.whenDone(sale.id, 3_000);
  await tab.createSender('sam', pretendApi({ [SOLD]: () => yes(1) }).call).send();
  await expect(early).resolves.toMatchObject({ state: 'done' });

  const waits = saleOf({ itemId: 'b' });
  await tab.keep(waits);
  const late = tab.whenDone(waits.id, 3_000);
  vi.advanceTimersByTime(3_000);
  await expect(late).resolves.toMatchObject({ state: 'waiting' });
});
