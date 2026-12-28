import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';

import type { Call } from '../src/api/call.ts';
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
} from './stock-phone.ts';

// What waits on the phone, and a hall in which the connection is weak, the API is away or the phone is full.

vi.mock(import('../src/offline/database.ts'), async () => fakeDatabase as never);
vi.mock(import('../src/offline/copy.ts'), async () => ({
  putItem: async () => {},
  dropItem: async () => {},
  mustReload: () => {},
}));
vi.mock(import('../src/offline/start.tsx'), async () => ({ loadNewVersion: async () => true }));

const START = Date.parse('2026-12-27T18:00:00Z');
const HOUR = 3_600_000;
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  newPhone('sam');
  return () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  };
});

/** One tab of the app: its modules, with nothing in their memory. */
async function openTab() {
  vi.resetModules();
  const [waiting, sending, store, clock, { ApiError }] = await Promise.all([
    import('../src/offline/waiting.ts'),
    import('../src/offline/sending.ts'),
    import('../src/offline/store.ts'),
    import('../src/api/clock.ts'),
    import('../src/api/call.ts'),
  ]);
  phone.ApiError = ApiError;
  store.subscribe(() => {});
  const connect = (call: Call) => sending.createSender('sam', call, new QueryClient());
  return { ...waiting, ...store, ...clock, connect };
}
type Sender = ReturnType<Awaited<ReturnType<typeof openTab>>['connect']>;

const SETTINGS = 'GET /v1/settings';
const PHOTOS = 'POST /v1/items/{itemId}/photos';
const UPLOADED = 'POST /v1/items/{itemId}/photos/{photoId}/uploaded';
const SOLD = 'POST /v1/items/{itemId}/mark-sold';
const HERE = { onlinePayments: false };
const place = (id: string) => ({ photo: { id }, upload: { url: `http://storage/${id}` } });
const takesPhotos = { [PHOTOS]: () => place('p'), [UPLOADED]: () => ({ id: 'p' }) };
const yes = { id: 'sale', priceCents: 1, heldFor: null };
const bytes = new Uint8Array([1, 2, 3]).buffer;
const kept = (id: string) => disk.get('entries')?.get(id) as unknown as Entry | undefined;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The app looks every five seconds whether something can go out. */
async function wait(sender: Sender, ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 5_000) {
    sender.send().catch(() => {});
    await vi.advanceTimersByTimeAsync(5_000);
  }
}

// ---- A weak connection

test('a photo may take ten minutes, as long as some of it is on its way', async () => {
  const tab = await openTab();
  const [front, back] = [photoOf({ itemId: 'a' }), photoOf({ itemId: 'a' }, { side: 'back' })];
  for (const photo of [front, back]) await tab.keep(photo, bytes);
  let [now, most] = [0, 0];
  const puts = pretendStorage(async (_url, _count, move) => {
    now += 1;
    most = Math.max(most, now);
    for (let part = 1; part <= 6; part += 1) {
      await sleep(100_000);
      move(part);
    }
    now -= 1;
    return new Response();
  });
  await wait(tab.connect(pretendApi(takesPhotos).call), 21 * 60_000);
  expect(puts).toHaveLength(2);
  expect(most).toBe(1); // two at once would share what little there is
  for (const { id } of [front, back]) expect(kept(id)).toMatchObject({ state: 'done' });
});

test('a photo that stands still is given up, begins anew ever more seldom, and never needs the person', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' });
  await tab.keep(photo, bytes);
  const at: number[] = [];
  pretendStorage((_url, _count, move) => {
    at.push(Date.now() - START);
    move(1);
    return 'hangs';
  });
  const sender = tab.connect(pretendApi(takesPhotos).call);
  await wait(sender, 3 * HOUR);
  const pauses = at.slice(1).map((time, index) => time - (at[index] ?? 0) - 120_000);
  expect(pauses[0]).toBeLessThanOrEqual(10_000);
  expect(pauses.at(-1)).toBeGreaterThan(200_000);
  expect(at.length).toBeLessThan(40);
  expect(kept(photo.id)).toMatchObject({ state: 'waiting', tries: 0 });

  // Somebody opens the app at another place.
  pretendStorage(() => new Response());
  await wait(sender, 120_000); // one can still be on its way
  sender.forgetConnection();
  await wait(sender, 5_000);
  expect(kept(photo.id)).toMatchObject({ state: 'done' });
});

/** The locks of the browser: whoever steals one gets it at once, and the other one hears of it. */
function pretendLocks(): void {
  const waiting = new Map<string, { begin: () => void; lose: () => void }[]>();
  const request = (
    name: string,
    { signal, steal }: { signal?: AbortSignal; steal?: boolean },
    work: () => Promise<void>,
  ) =>
    new Promise<void>((resolve, reject) => {
      const line = waiting.get(name) ?? [];
      waiting.set(name, line);
      const next = () => line[0]?.begin();
      const leave = () => {
        const wasFirst = line[0] === mine;
        if (line.includes(mine)) line.splice(line.indexOf(mine), 1);
        if (wasFirst) next();
      };
      const lose = () => reject(new DOMException('Lost', 'AbortError'));
      const mine = {
        lose,
        begin: () => {
          signal?.removeEventListener('abort', giveUp);
          work()
            .then(resolve, reject)
            .finally(leave)
            .catch(() => {});
        },
      };
      const giveUp = () => {
        leave();
        lose();
      };
      if (steal) {
        line.shift()?.lose();
        line.unshift(mine);
      } else {
        signal?.addEventListener('abort', giveUp);
        line.push(mine);
      }
      if (line[0] === mine) mine.begin();
    });
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: { request },
    storage: { persist: async () => false },
  });
}

test('another tab waits for a photo that takes long, and goes on when a tab says nothing any more', async () => {
  pretendLocks();
  const [one, two] = [await openTab(), await openTab()];
  const photo = photoOf({ itemId: 'a' });
  await one.keep(photo, bytes);
  let isAwake = true;
  const puts = pretendStorage(async (_url, count, move) => {
    if (count > 1) return new Response();
    for (let part = 1; isAwake; part += 1) {
      await sleep(100_000);
      if (isAwake) move(part);
    }
    return 'hangs';
  });
  one
    .connect(pretendApi(takesPhotos).call)
    .send()
    .catch(() => {});
  await vi.waitUntil(() => puts.length === 1);
  await two.look();
  const second = two.connect(pretendApi(takesPhotos).call);
  await wait(second, 10 * 60_000);
  expect(puts).toHaveLength(1);
  isAwake = false;
  await wait(second, 4 * 60_000);
  expect(puts).toHaveLength(2);
  expect(kept(photo.id)).toMatchObject({ state: 'done' });
});

test('a sale does not wait for a photo that fills the connection, and the photo comes after it', async () => {
  const tab = await openTab();
  const [photo, sale] = [photoOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  await tab.keep(photo, bytes);
  const happened: string[] = [];
  let isMoving = false;
  const api = pretendApi({
    ...takesPhotos,
    // As long as the photo is on its way, nothing else gets through.
    [SETTINGS]: async () => {
      if (!isMoving) return HERE;
      await sleep(4_000);
      return isMoving ? refusal(0) : HERE;
    },
    [SOLD]: () => {
      happened.push('sale');
      return yes;
    },
  });
  pretendStorage((_url, _count, move, ended) => {
    happened.push('photo');
    isMoving = true;
    move(1);
    ended(() => (isMoving = false));
    return happened.length === 1 ? 'hangs' : new Response();
  });
  const sender = tab.connect(api.call);
  await wait(sender, 10_000);
  expect(happened).toEqual(['photo']);
  await tab.keep(sale);
  await wait(sender, 15_000);
  expect(happened).toEqual(['photo', 'sale', 'photo']);
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
  expect(kept(photo.id)).toMatchObject({ state: 'done', tries: 0 });
});

test('on a good connection a sale goes out beside the photo, which is not begun anew', async () => {
  const tab = await openTab();
  const [photo, sale] = [photoOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  await tab.keep(photo, bytes);
  const answer = Promise.withResolvers<Response>();
  const puts = pretendStorage((_url, _count, move) => {
    move(1);
    return answer.promise;
  });
  const sender = tab.connect(pretendApi({ ...takesPhotos, [SOLD]: () => yes }).call);
  await wait(sender, 10_000);
  await tab.keep(sale);
  await wait(sender, 5_000);
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
  answer.resolve(new Response());
  await wait(sender, 5_000);
  expect(kept(photo.id)).toMatchObject({ state: 'done' });
  expect(puts).toHaveLength(1);
});

// ---- A phone that is full

test('what waits goes out from a full phone, once, and the photos make the room that is missing', async () => {
  const tab = await openTab();
  const card = addOf();
  const [front, sale] = [photoOf({ addId: card.id }), saleOf({ itemId: 'b' })];
  for (const entry of [card, sale]) await tab.keep(entry);
  await tab.keep(front, bytes);
  phone.isFull = true;
  const api = pretendApi({
    ...takesPhotos,
    'POST /v1/items': () => ({ id: 'new' }),
    [SOLD]: () => yes,
  });
  const puts = pretendStorage(() => new Response());
  const sender = tab.connect(api.call);
  expect(tab.isFull()).toBe(false);
  await wait(sender, 60_000);
  expect(api.routes().filter((route) => route !== SETTINGS)).toEqual([
    SOLD,
    'POST /v1/items',
    PHOTOS,
    UPLOADED,
  ]);
  expect(puts).toHaveLength(1);
  expect(tab.presentEntries().map(({ state }) => state)).toEqual(['done', 'done', 'done']);
  expect(tab.isFull()).toBe(true);
  expect(disk.get('files')?.size).toBe(0);
  // Something new is not taken, and the person hears it.
  await expect(tab.keep(saleOf({ itemId: 'c' }))).rejects.toThrow('No room');

  await expect(tab.saveRemembered()).rejects.toThrow('No room');
  phone.isFull = false;
  await tab.saveRemembered();
  expect(tab.isFull()).toBe(false);
  expect([card, sale, front].map(({ id }) => kept(id)?.state)).toEqual(['done', 'done', 'done']);
});

test('on a full phone nobody deletes what has no answer yet, and everybody what has not gone out', async () => {
  const tab = await openTab();
  const [lost, waits] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  for (const sale of [lost, waits]) await tab.keep(sale);
  phone.isFull = true;
  const sender = tab.connect(pretendApi({ [SOLD]: () => refusal(0) }).call);
  await sender.send();
  expect(tab.isFull()).toBe(true);
  await expect(tab.changeEntry(lost.id, 'delete')).resolves.toBe(false);
  await expect(tab.changeEntry(waits.id, 'delete')).resolves.toBe(true);
  expect(tab.presentEntries().map(({ id }) => id)).toEqual([lost.id]);
});

// ---- A clear no

test('the API did not take the sign-in and it cannot be renewed now: nothing was done, so it can be changed', async () => {
  const tab = await openTab();
  const [fresh, lost] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' }, { isUnclear: true })];
  for (const sale of [fresh, lost]) await tab.keep(sale);
  const api = pretendApi({ [SOLD]: () => refusal(503, undefined, undefined, true) });
  const sender = tab.connect(api.call);
  await wait(sender, 60_000);
  expect(kept(fresh.id)).toMatchObject({ state: 'waiting', isUnclear: false, tries: 0 });
  await expect(tab.changeEntry(fresh.id, 'delete')).resolves.toBe(true);
  // An earlier try got no answer, and this one says nothing about it.
  expect(kept(lost.id)).toMatchObject({ state: 'waiting', isUnclear: true });
});

// ---- The clock

test('a sale made with a wrong clock and without a connection gets its right time when it goes out', async () => {
  const tab = await openTab();
  const [behind, chosen] = [3 * HOUR, saleOf({ itemId: 'b' })];
  const soldAt = (time: number) => new Date(time).toISOString();
  const sale = saleOf({ itemId: 'a' });
  sale.body.soldAt = soldAt(tab.now());
  await tab.keep(sale);
  let tries = 0;
  const api = pretendApi({
    [SETTINGS]: () => {
      tab.noteTime(new Date(Date.now() + behind).toUTCString(), Date.now());
      return HERE;
    },
    [SOLD]: () => ((tries += 1) === 1 ? refusal(0) : yes),
  });
  const sender = tab.connect(api.call);
  await wait(sender, 15_000);
  const sent = api.asked.filter(({ route }) => route === SOLD).map(({ input }) => input);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0]).toMatchObject({ body: { soldAt: soldAt(START + behind) } });
  expect(kept(sale.id)).toMatchObject({ body: { soldAt: soldAt(START + behind) } });

  // From now on the phone knows it, and nothing is moved twice.
  chosen.body.soldAt = soldAt(tab.now());
  const made = chosen.body.soldAt;
  await tab.keep(chosen);
  await wait(sender, 5_000);
  expect(api.asked.at(-1)?.input).toMatchObject({ body: { soldAt: made } });
});

test('without a connection the next start counts with the last difference that the phone knew', async () => {
  const tab = await openTab();
  tab.noteTime(new Date(START + 3 * HOUR).toUTCString(), START);
  expect(tab.now()).toBe(START + 3 * HOUR);
  const next = await openTab();
  expect(next.now()).toBe(START + 3 * HOUR);
  expect(next.presentClock()).toEqual({ ahead: -3 * HOUR, isSure: false });
  // Somebody has put the clock right.
  next.noteTime(new Date(START).toUTCString(), START);
  expect((await openTab()).now()).toBe(START);
});

test('a clock that is set back while the app is open holds up nothing', async () => {
  const tab = await openTab();
  const [sale, broken] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  await tab.keep(sale);
  let isThere = false;
  const api = pretendApi({
    [SETTINGS]: () => (isThere ? HERE : refusal(0)),
    [SOLD]: ({ path }: { path: { itemId: string } }) =>
      path.itemId === 'b' ? refusal(500, 'internal_error') : yes,
  });
  const sender = tab.connect(api.call);
  await sender.send();
  isThere = true;
  vi.setSystemTime(START - 3 * HOUR);
  await sender.send();
  expect(kept(sale.id)).toMatchObject({ state: 'done' });

  await tab.keep(broken);
  await sender.send();
  vi.setSystemTime(START - 6 * HOUR);
  const asked = api.routes().filter((route) => route === SETTINGS).length;
  isThere = false; // what was heard "in three hours" says nothing about now
  await sender.send();
  expect(api.routes().filter((route) => route === SETTINGS)).toHaveLength(asked + 1);
  isThere = true;
  await wait(sender, 10_000);
  expect(kept(broken.id)?.tries).toBeGreaterThan(1);
});

// ---- The API is away

test.each([
  ['the phone gets no answer', () => refusal(0), 500],
  ['the API is away', () => refusal(503, 'unavailable', 2_000), 90],
  ['a page of somebody else answers', () => refusal(200), 90],
  ['the API wants ten minutes', () => refusal(429, 'too_many_requests', 600_000), 8],
])('%s: an hour with something waiting does not ask all the time', async (_, answer, most) => {
  const tab = await openTab();
  await tab.keep(saleOf({ itemId: 'a' }));
  await tab.keep(photoOf({ itemId: 'b' }), bytes);
  let isAway = true;
  const api = pretendApi({
    ...takesPhotos,
    [SETTINGS]: () => (isAway ? answer() : HERE),
    [SOLD]: () => yes,
  });
  pretendStorage(() => new Response());
  const sender = tab.connect(api.call);
  await wait(sender, HOUR);
  expect(api.routes().length).toBeGreaterThan(4);
  expect(api.routes().length).toBeLessThan(most);
  isAway = false;
  await wait(sender, 10 * 60_000);
  expect(tab.presentEntries().map(({ state }) => state)).toEqual(['done', 'done']);
});

test('the API answers the question and nothing else: that is asked ever more seldom, too', async () => {
  const tab = await openTab();
  await tab.keep(saleOf({ itemId: 'a' }));
  const api = pretendApi({ [SOLD]: () => refusal(503, 'unavailable', 2_000) });
  await wait(tab.connect(api.call), HOUR);
  expect(api.routes().filter((route) => route === SOLD).length).toBeLessThan(90);
});
