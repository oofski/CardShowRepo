import { QueryClient } from '@tanstack/react-query';
import { beforeEach, expect, test, vi } from 'vitest';

import type { Call } from '../src/api/call.ts';
import { again, type Entry } from '../src/offline/entries.ts';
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

test('photos that are too large for the connection let all the others go first', async () => {
  const tab = await openTab();
  const large = [photoOf({ itemId: 'large 1' }), photoOf({ itemId: 'large 2' })];
  const small = [photoOf({ itemId: 'small 1' }), photoOf({ itemId: 'small 2' })];
  for (const photo of [...large, ...small]) await tab.keep(photo, bytes);
  const api = pretendApi({
    ...takesPhotos,
    [PHOTOS]: ({ path }: { path: { itemId: string } }) => place(path.itemId),
  });
  // The hall ends each connection after a while. Until then a small one is through.
  const puts = pretendStorage(async (url, _count, move) => {
    await sleep(20_000);
    move(1);
    return url.includes('large') ? 'nothing' : new Response();
  });
  const sender = tab.connect(api.call);
  await wait(sender, 3 * 60_000);
  for (const { id } of small) expect(kept(id)).toMatchObject({ state: 'done' });
  for (const { id } of large) expect(kept(id)).toMatchObject({ state: 'waiting', tries: 0 });
  // Both of them get their turn again and again.
  const { length } = puts;
  await wait(sender, HOUR);
  const later = puts.slice(length).map((url) => url.at(-1));
  expect(new Set(later.slice(0, 2))).toEqual(new Set(['1', '2']));
  expect(later.length).toBeLessThan(25);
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

test('a sale that nobody has answered yet goes out before the next photo begins', async () => {
  const tab = await openTab();
  for (const itemId of ['a', 'b']) await tab.keep(photoOf({ itemId }), bytes);
  const happened: string[] = [];
  const first = Promise.withResolvers<Response>();
  pretendStorage(() => {
    happened.push('photo');
    return happened.length === 1 ? first.promise : new Response();
  });
  const api = pretendApi({
    ...takesPhotos,
    [SETTINGS]: async () => {
      if (happened.length > 0) await sleep(3_000); // slow, and good enough
      return HERE;
    },
    [SOLD]: () => {
      happened.push('sale');
      return yes;
    },
  });
  const sender = tab.connect(api.call);
  await wait(sender, 10_000);
  await tab.keep(saleOf({ itemId: 'c' }));
  sender.send().catch(() => {});
  await vi.advanceTimersByTimeAsync(1_000);
  first.resolve(new Response()); // while the app still asks whether somebody is there
  await wait(sender, 10_000);
  expect(happened).toEqual(['photo', 'sale', 'photo']);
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

test('room comes back while an answer is on its way: what the page remembered is over', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  phone.isFull = true;
  const api = pretendApi({
    [SOLD]: async () => {
      await sleep(1_000);
      phone.isFull = false;
      return yes;
    },
  });
  await wait(tab.connect(api.call), 60_000);
  expect(api.routes().filter((route) => route === SOLD)).toHaveLength(1);
  expect(tab.presentEntries()).toMatchObject([{ state: 'done' }]);
  expect(kept(sale.id)).toMatchObject({ state: 'done' });
});

test('a smaller photo in place of one that is too large for the connection gets its turn', async () => {
  const tab = await openTab();
  const [large, small] = [photoOf({ itemId: 'a' }), photoOf({ itemId: 'a' })];
  await tab.keep(large, bytes);
  const api = pretendApi({
    ...takesPhotos,
    [PHOTOS]: (_, count) => place(count === 1 ? 'large' : 'small'),
  });
  const puts = pretendStorage(async (url, _count, move) => {
    await sleep(20_000);
    move(1);
    return url.includes('large') ? 'nothing' : new Response();
  });
  const sender = tab.connect(api.call);
  await wait(sender, 30_000);
  await tab.keep(small, bytes);
  await wait(sender, 3 * 60_000);
  expect(kept(small.id)).toMatchObject({ state: 'done' });
  expect(kept(large.id)).toBeUndefined(); // or it would take the place of the new one
  const { length } = puts;
  await wait(sender, HOUR);
  expect(puts).toHaveLength(length);
});

const problem = { status: 0, code: 'not_uploaded', message: '' };

test('a phone that cannot read what waits is not called full', async () => {
  const tab = await openTab();
  phone.isAsleep = true;
  await expect(tab.changeEntry('any', again)).rejects.toThrow('did not open');
  expect(tab.isFull()).toBe(false);
});

test('"Try again" works on a full phone, too: it is the same request, and it makes room', async () => {
  const tab = await openTab();
  const photo = photoOf({ itemId: 'a' }, { state: 'stuck', tries: 10, problem });
  await tab.keep(photo, bytes);
  phone.isFull = true;
  pretendStorage(() => new Response());
  await tab.tryAgain(photo.id);
  expect(tab.isFull()).toBe(true);
  await wait(tab.connect(pretendApi(takesPhotos).call), 5_000);
  expect(tab.presentEntries()).toMatchObject([{ state: 'done' }]);
  expect(disk.get('files')?.size).toBe(0);
  expect(tab.presentRefused()).toBeUndefined(); // no tap was in vain
});

test('an answer of the person that a full phone does not take changes nothing, and the page knows why', async () => {
  const tab = await openTab();
  const body = { slab: { grader: 'PSA', certNumber: '12345678' } } as const;
  const deleted = saleOf({ itemId: 'a' }, { state: 'stuck', problem, again: body });
  const refused = saleOf({ itemId: 'b' }, { state: 'stuck', problem });
  for (const sale of [deleted, refused]) await tab.keep(sale);
  const before = tab.presentEntries();
  phone.isFull = true;
  await expect(tab.addAgain(deleted.id)).rejects.toThrow('No room');
  expect(tab.isFull()).toBe(true);
  expect(tab.presentRefused()?.has(deleted.id)).toBe(true);
  await expect(tab.changeEntry(refused.id, again)).rejects.toThrow('No room');
  expect(tab.presentRefused()).toEqual(new Set([refused.id]));
  expect(tab.presentEntries()).toEqual(before);

  // It is no longer true as soon as there is room, also when nobody taps again.
  await expect(tab.saveRemembered()).rejects.toThrow('No room');
  expect(tab.isFull()).toBe(true);
  phone.isFull = false;
  await tab.saveRemembered();
  expect(tab.isFull()).toBe(false);
  expect(tab.presentRefused()).toBeUndefined();
  expect(tab.presentEntries()).toEqual(before);
  await expect(tab.readEntries()).resolves.toEqual(before);
});

// ---- A clear no

test('the API did not take the sign-in and it cannot be renewed now: nothing was done, so it can be changed', async () => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const api = pretendApi({ [SOLD]: () => refusal(503, undefined, undefined, true) });
  await wait(tab.connect(api.call), 60_000);
  expect(api.routes()).toContain(SOLD);
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: false, tries: 0 });
  await expect(tab.changeEntry(sale.id, 'delete')).resolves.toBe(true);
});

test.each([
  ['the sign-in cannot be renewed now', () => refusal(503, undefined, undefined, true)],
  ['too many people send at once', () => refusal(429, 'too_many_requests', 5_000)],
])('%s: that says nothing about an earlier try whose answer got lost', async (_, answer) => {
  const tab = await openTab();
  const sale = saleOf({ itemId: 'a' });
  await tab.keep(sale);
  const api = pretendApi({ [SOLD]: (_input, count) => (count === 1 ? refusal(0) : answer()) });
  await wait(tab.connect(api.call), 60_000);
  expect(api.routes().filter((route) => route === SOLD).length).toBeGreaterThan(1);
  expect(kept(sale.id)).toMatchObject({ state: 'waiting', isUnclear: true });
  await expect(tab.changeEntry(sale.id, 'delete')).resolves.toBe(false);
});

test('a request that nobody has answered is no sign that somebody is there', async () => {
  const tab = await openTab();
  const [first, second] = [saleOf({ itemId: 'a' }), saleOf({ itemId: 'b' })];
  await tab.keep(first);
  let isAway = false;
  const api = pretendApi({
    [SETTINGS]: () => (isAway ? refusal(0) : HERE),
    [SOLD]: () => {
      isAway = true;
      return refusal(0);
    },
  });
  const sender = tab.connect(api.call);
  await sender.send();
  expect(kept(first.id)).toMatchObject({ isUnclear: true });
  // The next card is sold a second later. Its price can still be corrected.
  await tab.keep(second);
  sender.forgetConnection();
  await sender.send();
  expect(kept(second.id)).toMatchObject({ isUnclear: false });
  expect(api.routes().filter((route) => route === SOLD)).toHaveLength(1);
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
  const [sale, broken, last] = ['a', 'b', 'c'].map((itemId) => saleOf({ itemId }));
  if (!sale || !broken || !last) throw new Error('Three sales');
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
  await tab.keep(last);
  await sender.send();
  expect(kept(last.id)).toMatchObject({ state: 'done' });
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
