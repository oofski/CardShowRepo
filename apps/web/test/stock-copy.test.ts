import { beforeEach, expect, test, vi } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import { KEPT_SINCE } from '../src/kept.ts';
import { run } from '../src/run.ts';
import {
  disk,
  fakeDatabase,
  newPhone,
  phone,
  pretendApi,
  refusal,
  switchOn,
} from './stock-phone.ts';

vi.mock(import('../src/offline/database.ts'), async () => fakeDatabase as never);

type FullItem = Answer<'GET /v1/items/{itemId}'>;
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

async function openApp() {
  vi.resetModules();
  const [copy, { ApiError }] = await Promise.all([
    import('../src/offline/copy.ts'),
    import('../src/api/call.ts'),
  ]);
  phone.ApiError = ApiError;
  return copy;
}

const photo = (kind: 'front' | 'back'): FullItem['photos'][number] => ({
  id: kind,
  kind,
  status: 'ready',
  problem: null,
  links: { large: 'l', thumbnail: `small ${kind}`, original: 'o' },
  cut: null,
  corners: null,
  settings: null,
  checks: null,
  certCheck: null,
  createdAt: '2026-12-27T12:00:00Z',
});
const itemOf = (number: number, more: Partial<FullItem> = {}): FullItem => ({
  id: `item-${number}`,
  sellerId: 'shop',
  card: null,
  sealedProduct: null,
  slab: { grader: 'PSA', certNumber: String(number), grade: '9', check: 'not_checked' },
  serial: null,
  priceCents: number,
  costCents: 12_345,
  currency: 'USD',
  visibility: 'live',
  saleState: 'available',
  ships: false,
  inCollection: false,
  isShownInCollection: false,
  takesCollectionOffers: true,
  handedOverOfferId: null,
  photos: [photo('back'), photo('front')],
  flags: [],
  removal: null,
  version: 1,
  createdAt: new Date(START - number * 1_000).toISOString(),
  updatedAt: new Date(START).toISOString(),
  ...more,
});
const ITEMS = 'GET /v1/items';
/** `pages`: what the API has, page by page. */
const apiWith = (pages: FullItem[][], answers: Parameters<typeof pretendApi>[0] = {}) =>
  pretendApi({
    [ITEMS]: ({ query }: { query: { after?: string } }) => {
      const page = Number(query.after ?? 0);
      return { items: pages[page] ?? [], next: page + 1 < pages.length ? String(page + 1) : null };
    },
    'GET /v1/seller/booths': () => ({ booths: [], itemsWithoutShow: 0 }),
    'GET /v1/deals': () => ({ deals: [] }),
    ...answers,
  });
const idsOf = (items: readonly { id: string }[]) => items.map(({ id }) => id);
const onDisk = () => [...(disk.get('items')?.keys() ?? [])].toSorted();

test('loads page by page, keeps it for the next start, and asks again only when it is old', async () => {
  const api = apiWith([[itemOf(1), itemOf(2)], [itemOf(3)]]);
  const app = await openApp();
  await app.openCopy(api.call, 'shop');
  expect(idsOf(app.presentCopy().items)).toEqual(['item-1', 'item-2', 'item-3']);
  expect(app.presentCopy()).toMatchObject({ isWhole: true, loadedAt: START, error: null });
  expect(api.asked.find(({ route }) => route === ITEMS)?.input).toEqual({
    query: { sellerId: 'shop', isSold: 'false', limit: 100, after: undefined },
  });
  const asked = api.asked.length;

  const again = await openApp(); // the phone was switched off
  vi.setSystemTime(START + 9 * 60_000);
  await again.openCopy(api.call, 'shop');
  expect(idsOf(again.presentCopy().items)).toEqual(['item-1', 'item-2', 'item-3']);
  expect(api.asked).toHaveLength(asked);
  vi.setSystemTime(START + 11 * 60_000);
  await again.openCopy(api.call, 'shop');
  expect(api.asked.length).toBeGreaterThan(asked);
});

test('without a connection it is there as it was, and says why it is old', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const again = await openApp();
  vi.setSystemTime(START + 60 * 60_000);
  vi.stubGlobal('navigator', { onLine: false });
  await again.openCopy(apiWith([], { [ITEMS]: () => refusal(0) }).call, 'shop');
  expect(again.presentCopy()).toMatchObject({
    items: [{ id: 'item-1' }],
    loadedAt: START,
    error: { code: 'offline' },
  });
});

test('of the photos only the small one of the front stays', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const kept = JSON.stringify([...(disk.get('items')?.values() ?? [])]);
  expect(kept).toContain('small front');
  expect(kept).not.toMatch(/small back|"large"|"original"/);
  expect(app.presentCopy().items[0]?.costCents).toBe(12_345); // the API gives it to the owner only
});

test('a card that was sold or changed while the copy was loaded is not there as it was', async () => {
  const app = await openApp();
  const pages = [[itemOf(1), itemOf(2), itemOf(4)], [itemOf(3)]];
  const api = apiWith(pages, {
    [ITEMS]: async ({ query }: { query: { after?: string } }) => {
      if (query.after === undefined) return { items: pages[0], next: '1' };
      await app.dropItem('item-1');
      await app.putItem(itemOf(2, { priceCents: 99 }));
      await app.putItem(itemOf(4, { saleState: 'sold' }));
      await app.putItem(itemOf(9, { sellerId: 'another shop' }));
      return { items: pages[1], next: null };
    },
  });
  await app.openCopy(api.call, 'shop');
  expect(idsOf(app.presentCopy().items)).toEqual(['item-2', 'item-3']);
  expect(app.presentCopy().items[0]?.priceCents).toBe(99);
  expect(onDisk()).toEqual(['item-2', 'item-3']);
});

test('a new copy takes the place of the old one: what is sold or of another shop is gone', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1), itemOf(2)]]).call, 'shop');
  const other = apiWith([[itemOf(7, { sellerId: 'other' })]]);
  await app.openCopy(other.call, 'other');
  expect(idsOf(app.presentCopy().items)).toEqual(['item-7']);
  expect(onDisk()).toEqual(['item-7']);
});

test.each([true, false])(
  'whoever signs out while it is loaded leaves nothing behind (emptied already: %s)',
  async (isEmptied) => {
    const app = await openApp();
    const api = apiWith([], {
      [ITEMS]: async () => {
        localStorage.removeItem('session');
        if (isEmptied) await app.forgetCopy(undefined);
        return { items: [itemOf(1)], next: null };
      },
    });
    await app.openCopy(api.call, 'shop');
    expect(onDisk()).toEqual([]);
    expect(JSON.stringify(localStorage)).not.toContain('loadedAt');
  },
);

test('on a full phone the copy from before stays, and the next start without a connection has it', async () => {
  const app = await openApp();
  const pages = [[itemOf(1)]];
  const { call } = apiWith(pages);
  await app.openCopy(call, 'shop');
  phone.isFull = true;
  pages[0] = [itemOf(2)];
  vi.setSystemTime(START + 11 * 60_000);
  await app.openCopy(call, 'shop').catch(() => {}); // it is reported
  expect(idsOf(app.presentCopy().items)).toEqual(['item-2']);
  const again = await openApp();
  vi.stubGlobal('navigator', { onLine: false });
  await again.openCopy(apiWith([], { [ITEMS]: () => refusal(0) }).call, 'shop');
  expect(again.presentCopy()).toMatchObject({ items: [{ id: 'item-1' }], loadedAt: START });
});

test('a phone that wakes up late does not go back to its old copy', async () => {
  const pages = [[itemOf(1)]];
  const { call } = apiWith(pages);
  await (await openApp()).openCopy(call, 'shop');
  const app = await openApp();
  Object.assign(phone, { isAsleep: true, isFull: true });
  pages[0] = [itemOf(2)];
  await app.openCopy(call, 'shop').catch(() => {}); // it is reported
  phone.isAsleep = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(idsOf(app.presentCopy().items)).toEqual(['item-2']);
});

test('cards of another shop never count as those of this one, also when the phone breaks off', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  phone.isFull = true;
  const other = apiWith([[itemOf(7, { sellerId: 'other' })]]);
  await app.openCopy(other.call, 'other').catch(() => {});
  expect(JSON.stringify(localStorage)).not.toContain('loadedAt');
});

test('a card for the shop that was just chosen does not get into the list of the one before', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const refused = apiWith([], { [ITEMS]: () => refusal(400, 'invalid_request') });
  await app.openCopy(refused.call, 'other');
  await app.putItem(itemOf(7, { sellerId: 'other' }));
  expect(idsOf(app.presentCopy().items)).toEqual(['item-7']);
  await app.openCopy(refused.call, 'shop');
  expect(idsOf(app.presentCopy().items)).toEqual(['item-1']);
});

test('a card of the shop before that is sold or deleted is gone from its list, too', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1), itemOf(2)]]).call, 'shop');
  const refused = apiWith([], { [ITEMS]: () => refusal(400, 'invalid_request') });
  await app.openCopy(refused.call, 'other');
  await app.dropItem('item-1');
  await app.openCopy(refused.call, 'shop');
  expect(idsOf(app.presentCopy().items)).toEqual(['item-2']);
});

test('a card that was added while the phone reads its copy is there', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const again = await openApp();
  phone.afterRead = () => run(() => again.putItem(itemOf(2)));
  await again.openCopy(apiWith([]).call, 'shop');
  expect(idsOf(again.presentCopy().items)).toEqual(['item-1', 'item-2']);
});

test('two tabs: what one has changed is in the other one, also while that one loads', async () => {
  const [one, two] = [await openApp(), await openApp()];
  // Both show the inventory.
  for (const { subscribe } of [one, two]) subscribe(() => {});
  await one.openCopy(apiWith([[itemOf(1), itemOf(2)]]).call, 'shop');
  const slow = Promise.withResolvers<unknown>();
  const colleague = itemOf(3, { priceCents: 99 });
  const api = apiWith([], {
    [ITEMS]: (_, count) =>
      count === 1 ? slow.promise : { items: [itemOf(2), colleague], next: null },
  });
  vi.setSystemTime(START + 11 * 60_000);
  const opened = two.openCopy(api.call, 'shop');
  await vi.waitUntil(() => api.routes().includes(ITEMS));
  await one.putItem(itemOf(3));
  await one.dropItem('item-1');
  slow.resolve({ items: [itemOf(1), itemOf(2)], next: null });
  await opened;
  expect(idsOf(two.presentCopy().items)).toEqual(['item-2', 'item-3']);
  expect(onDisk()).toEqual(['item-2', 'item-3']);

  // A colleague changes the card afterwards. What this tab knows of it by itself is older than that.
  vi.setSystemTime(START + 22 * 60_000);
  await two.openCopy(api.call, 'shop');
  await vi.waitUntil(() => one.presentCopy().loadedAt === START + 22 * 60_000);
  expect(one.presentCopy().items.map(({ priceCents }) => priceCents)).toEqual([2, 99]);
});

test('for the next person it is emptied, and for the same one it stays', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  await app.forgetCopy('sam');
  expect(onDisk()).toEqual(['item-1']);
  localStorage.setItem('session', JSON.stringify({ userId: 'kim' }));
  await app.forgetCopy('kim');
  expect(onDisk()).toEqual([]);
});

// The second answer is for somebody who also has a shop of their own.
test.each([
  [403, 'forbidden'],
  [404, 'not_found'],
])('whoever does not work there any more loses the copy (%i)', async (status, code) => {
  const app = await openApp();
  let isMember = true;
  const { call } = apiWith([], {
    [ITEMS]: () => (isMember ? { items: [itemOf(1)], next: null } : refusal(status, code)),
  });
  await app.openCopy(call, 'shop');
  expect(onDisk()).toEqual(['item-1']);
  isMember = false;
  vi.setSystemTime(START + 11 * 60_000);
  await app.openCopy(call, 'shop');
  expect(onDisk()).toEqual([]);
  expect(app.presentCopy().items).toEqual([]);
});

test('a copy that is too old for the app counts as none, and one of another form too', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const { 'u:sam:copy': about = '' } = localStorage as unknown as Record<string, string>;
  const others = [about.replace(KEPT_SINCE, '0.9'), about.replace('"shape":1', '"shape":0')];
  for (const [index, other] of others.entries()) {
    expect(other).not.toBe(about);
    localStorage.setItem('u:sam:copy', other);
    const again = await openApp();
    await again.openCopy(apiWith([[itemOf(10 + index)]]).call, 'shop');
    expect(idsOf(again.presentCopy().items)).toEqual([`item-${10 + index}`]);
  }
});

test('a phone that does not answer at once is asked again', async () => {
  const app = await openApp();
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const again = await openApp();
  vi.stubGlobal('navigator', { onLine: false });
  vi.stubGlobal('document', { visibilityState: 'visible' });
  phone.isAsleep = true;
  await again.openCopy(apiWith([], { [ITEMS]: () => refusal(0) }).call, 'shop');
  expect(again.presentCopy().items).toEqual([]);
  phone.isAsleep = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(idsOf(again.presentCopy().items)).toEqual(['item-1']);
});

test('more than 50 pages: the newest are there, and the copy knows that it is not all', async () => {
  const app = await openApp();
  const pages = Array.from({ length: 51 }, (_, page) => [itemOf(page)]);
  await app.openCopy(apiWith(pages).call, 'shop');
  expect(app.presentCopy().items).toHaveLength(50);
  expect(app.presentCopy().isWhole).toBe(false);
});

test('the first page of a large inventory is there while the rest is loaded, with who holds what', async () => {
  const app = await openApp();
  const [second, third] = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  const hold = { id: 'o', itemId: 'item-1', status: 'accepted', hold: { isActive: true } };
  const api = apiWith([], {
    [ITEMS]: (_, count) =>
      [{ items: [itemOf(1)], next: '1' }, second.promise, third.promise][count - 1],
    'GET /v1/deals': () => ({ deals: [hold] }),
  });
  const opened = app.openCopy(api.call, 'shop');
  await vi.waitUntil(() => api.routes().filter((route) => route === ITEMS).length === 2);
  expect(app.presentCopy()).toMatchObject({
    items: [{ id: 'item-1' }],
    holds: [{ id: 'o' }],
    loadedAt: 0,
  });
  await app.putItem(itemOf(9)); // it was scanned meanwhile
  second.resolve({ items: [itemOf(2)], next: '2' });
  await vi.waitUntil(() => app.presentCopy().items.length > 2);
  expect(idsOf(app.presentCopy().items)).toEqual(['item-1', 'item-2', 'item-9']);
  third.resolve({ items: [itemOf(3)], next: null });
  await opened;
  expect(idsOf(app.presentCopy().items)).toEqual(['item-1', 'item-2', 'item-3', 'item-9']);
});

test('the connection breaks in the middle of the first copy: what has arrived is there without one, and the rest comes later', async () => {
  const app = await openApp();
  const pages = [[itemOf(1), itemOf(2)], [itemOf(3)], [itemOf(4)]];
  let most = 2;
  let asked = 0;
  const open = async (copy: typeof app) => {
    const api = apiWith(pages, {
      [ITEMS]: ({ query }: { query: { after?: string } }) => {
        asked += 1;
        const page = Number(query.after ?? 0);
        if (page >= most) return refusal(0);
        return { items: pages[page], next: page < 2 ? String(page + 1) : null };
      },
    });
    const opened = copy.openCopy(api.call, 'shop');
    await vi.advanceTimersByTimeAsync(30_000);
    await opened;
    const { items, isWhole, error } = copy.presentCopy();
    return { ids: idsOf(items), isWhole, code: error?.code };
  };
  const part = ['item-1', 'item-2', 'item-3'];
  await expect(open(app)).resolves.toEqual({ ids: part, isWhole: false, code: 'offline' });
  expect(onDisk()).toEqual(part);
  expect(app.presentCopy().loadedAt).toBeGreaterThan(0); // the page says from when it is

  // Less than before takes nothing away.
  most = 1;
  await expect(open(app)).resolves.toEqual({ ids: part, isWhole: false, code: 'offline' });
  // It is not old, and it is loaded again all the same, also after the next start.
  most = 3;
  const all = ['item-1', 'item-2', 'item-3', 'item-4'];
  const next = await openApp();
  await expect(open(next)).resolves.toEqual({ ids: all, isWhole: true, code: undefined });
  expect(onDisk()).toEqual(all);
  asked = 0;
  await open(next);
  expect(asked).toBe(0);

  // One that is whole stays as it is when the next one breaks off.
  pages[0] = [itemOf(9)];
  most = 2;
  vi.setSystemTime(START + 3_600_000);
  await expect(open(next)).resolves.toEqual({ ids: all, isWhole: true, code: 'offline' });
  expect(onDisk()).toEqual(all);
});

test('the network hangs in the middle of the first copy: what has arrived is on the phone at once', async () => {
  const app = await openApp();
  const pages = [
    [itemOf(1), itemOf(2)],
    [itemOf(3), itemOf(4)],
  ];
  const second = Promise.withResolvers<void>();
  const api = apiWith([], {
    [ITEMS]: async (_, count) => {
      if (count === 2) await second.promise;
      if (count === 3) await new Promise(() => {});
      return { items: pages[count - 1], next: String(count) };
    },
  });
  run(() => app.openCopy(api.call, 'shop'));
  await vi.waitUntil(() => app.presentCopy().kept > 0);
  expect(app.presentCopy()).toMatchObject({ isWhole: false, kept: 2, loadedAt: 0 });
  expect(onDisk()).toEqual(['item-1', 'item-2']);
  // Asked for before these, and it comes after them.
  await app.dropItem('item-1');
  await app.dropItem('item-3');
  await app.putItem(itemOf(9));
  second.resolve();
  await vi.waitUntil(() => app.presentCopy().kept === 3);
  const there = ['item-2', 'item-4', 'item-9'];
  expect(idsOf(app.presentCopy().items)).toEqual(there);
  expect(onDisk()).toEqual(there);

  // Somebody closes the app, and opens it again in the hall.
  const next = await openApp();
  vi.stubGlobal('navigator', { onLine: false });
  await next.openCopy(apiWith([], { [ITEMS]: () => refusal(0) }).call, 'shop');
  expect(idsOf(next.presentCopy().items)).toEqual(there);
  expect(next.presentCopy()).toMatchObject({ isWhole: false, kept: 3 });
  expect(next.presentCopy().loadedAt).toBeGreaterThanOrEqual(START);
  // It is not old, and it is loaded again as soon as there is a connection.
  vi.stubGlobal('navigator', { onLine: true });
  await (await openApp()).openCopy(apiWith([[itemOf(5)]]).call, 'shop');
  expect(onDisk()).toEqual(['item-5']);
});

test('a large inventory is written twice at most while it is loaded, and never once more for each page', async () => {
  const app = await openApp();
  const pages = Array.from({ length: 30 }, (_, page) =>
    Array.from({ length: 10 }, (_item, index) => itemOf(page * 10 + index)),
  );
  await app.openCopy(apiWith(pages).call, 'shop');
  expect(onDisk()).toHaveLength(300);
  expect(phone.rows).toBeLessThanOrEqual(600);
});

test.each([1, 2, 3, 4])(
  'a phone that is full from page %i on says only how many of the newest it has',
  async (from) => {
    const app = await openApp();
    const api = apiWith([], {
      [ITEMS]: (_, count) => {
        phone.isFull = count >= from;
        return count < 5 ? { items: [itemOf(count)], next: String(count) } : new Promise(() => {});
      },
    });
    run(() => app.openCopy(api.call, 'shop'));
    await vi.waitUntil(() => app.presentCopy().items.length === 4);
    await vi.advanceTimersByTimeAsync(1_000);
    const { kept, items } = app.presentCopy();
    expect(kept).toBeLessThan(4);
    expect(onDisk()).toEqual(idsOf(items).slice(0, kept));
  },
);

test('a phone that begins slowly and is full then says only how many of the newest it has', async () => {
  const app = await openApp();
  phone.writeMs = 300; // the second page is there before the first one is written, so both are
  const api = apiWith([], {
    [ITEMS]: async (_, count) => {
      if (count === 3) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        phone.isFull = true;
      }
      if (count === 4) await new Promise(() => {});
      return { items: [itemOf(count)], next: String(count) };
    },
  });
  run(() => app.openCopy(api.call, 'shop'));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(app.presentCopy()).toMatchObject({ kept: 2, isWhole: false });
  expect(app.presentCopy().items).toHaveLength(3);
  expect(onDisk()).toEqual(['item-1', 'item-2']);
});

test.each([2, 3, 6])(
  'the page has all cards and is closed after %i slow writes: the next start knows whether it has all of them',
  async (writes) => {
    phone.writeMs = 120;
    const app = await openApp();
    const pages = Array.from({ length: 10 }, (_, page) => [itemOf(page * 2), itemOf(page * 2 + 1)]);
    const api = apiWith([], {
      [ITEMS]: async ({ query }: { query: { after?: string } }) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const page = Number(query.after ?? 0);
        return { items: pages[page], next: page < 9 ? String(page + 1) : null };
      },
    });
    phone.writesLeft = writes;
    run(() => app.openCopy(api.call, 'shop'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(app.presentCopy()).toMatchObject({ isWhole: true });
    expect(app.presentCopy().items).toHaveLength(20);

    switchOn();
    phone.writeMs = 0;
    const next = await openApp();
    vi.stubGlobal('navigator', { onLine: false });
    await next.openCopy(apiWith([], { [ITEMS]: () => refusal(0) }).call, 'shop');
    const { kept, isWhole, loadedAt } = next.presentCopy();
    expect(kept).toBeGreaterThan(0);
    expect(isWhole).toBe(kept === 20);
    expect(loadedAt).toBeLessThan(START + 5_000);
  },
);

test('all that the page has is written at once when the last page is there before the phone was ready', async () => {
  phone.writeMs = 120;
  const app = await openApp();
  const pages = Array.from({ length: 10 }, (_, page) => [itemOf(page * 2), itemOf(page * 2 + 1)]);
  run(() => app.openCopy(apiWith(pages).call, 'shop'));
  await vi.advanceTimersByTimeAsync(400); // three writes at most, and not one for each page
  expect(onDisk()).toHaveLength(20);
});

test('a page of the first copy that the phone did not take is not left out in the middle', async () => {
  const app = await openApp();
  phone.isFull = true;
  const api = apiWith([], {
    [ITEMS]: async (_, count) => {
      if (count === 2) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        phone.isFull = false;
      }
      return count < 3 ? { items: [itemOf(count)], next: String(count) } : new Promise(() => {});
    },
  });
  run(() => app.openCopy(api.call, 'shop'));
  await vi.advanceTimersByTimeAsync(3_000);
  expect(app.presentCopy()).toMatchObject({ items: [{ id: 'item-1' }, { id: 'item-2' }], kept: 0 });
  expect(onDisk()).toEqual([]);
});

test('one that is whole stays until the next one is whole, also when that one begins with more cards', async () => {
  await (await openApp()).openCopy(apiWith([[itemOf(1), itemOf(2)]]).call, 'shop');
  const app = await openApp();
  vi.setSystemTime(START + HOUR);
  const api = apiWith([], {
    [ITEMS]: (_, count) =>
      count === 1 ? { items: [itemOf(7), itemOf(8), itemOf(9)], next: '1' } : new Promise(() => {}),
  });
  run(() => app.openCopy(api.call, 'shop'));
  await vi.waitUntil(() => api.routes().filter((route) => route === ITEMS).length === 2);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(app.presentCopy()).toMatchObject({ isWhole: true });
  expect(idsOf(app.presentCopy().items)).toEqual(['item-1', 'item-2']);
  expect(onDisk()).toEqual(['item-1', 'item-2']);
});

test('while the API is away the inventory is asked for more seldom than on a good day', async () => {
  const app = await openApp();
  let isAway = false;
  const api = apiWith([[itemOf(1)]], {
    [ITEMS]: () => (isAway ? refusal(400, 'invalid_request') : { items: [itemOf(1)], next: null }),
  });
  const tables = () => api.routes().filter((route) => route === ITEMS).length;
  /** The page looks every minute. */
  const passHours = async (hours: number) => {
    const before = tables();
    for (let minute = 0; minute < hours * 60; minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
      if (!app.isTooEarly()) await app.openCopy(api.call, 'shop');
    }
    return tables() - before;
  };
  await app.openCopy(api.call, 'shop');
  const good = await passHours(3);
  isAway = true;
  const bad = await passHours(3);
  expect(good).toBeGreaterThan(10);
  expect(bad).toBeGreaterThan(5);
  expect(bad).toBeLessThan(good + 5); // the first tries come a little sooner
  isAway = false;
  await passHours(0.2);
  expect(app.presentCopy().error).toBeNull();
});

test('something in it is known to be wrong: it is loaded again after the next start, too', async () => {
  const app = await openApp();
  const pages = [[itemOf(1), itemOf(2)]];
  await app.openCopy(apiWith(pages).call, 'shop');
  vi.stubGlobal('navigator', { onLine: false });
  const offline = apiWith([], { [ITEMS]: () => refusal(0) });
  const again = await openApp();
  await again.openCopy(offline.call, 'shop');
  again.mustReload();
  await vi.advanceTimersByTimeAsync(0);
  expect(offline.routes()).toContain(ITEMS);

  pages[0] = [itemOf(2)];
  const next = await openApp();
  await next.openCopy(apiWith(pages).call, 'shop');
  expect(idsOf(next.presentCopy().items)).toEqual(['item-2']);
});

test('a hold is known behind any number of open offers, and a show of the last days stays in the copy', async () => {
  const app = await openApp();
  const open = { id: 'open', itemId: 'item-2', status: 'open', hold: null };
  const accepted = { id: 'o', itemId: 'item-1', status: 'accepted', hold: { isActive: true } };
  const tableUntil = (id: string, endsAt: string) => ({ id, show: { endsAt } });
  const api = apiWith([[itemOf(1)]], {
    'GET /v1/deals': ({ query }: { query: { after?: string } }) =>
      query.after === undefined
        ? { deals: [open], next: 'second' }
        : { deals: [accepted], next: null },
    'GET /v1/seller/booths': ({ query }: { query: { isOver?: string } }) => ({
      booths:
        query.isOver === 'true'
          ? [
              tableUntil('last weekend', '2026-12-21T00:00:00Z'),
              tableUntil('last month', '2026-11-29T00:00:00Z'),
            ]
          : [tableUntil('now', '2026-12-28T00:00:00Z')],
    }),
  });
  await app.openCopy(api.call, 'shop');
  const { holds, tables } = app.presentCopy();
  expect(idsOf(holds)).toEqual(['o']);
  expect(idsOf(tables)).toEqual(['now', 'last weekend']);
});

test('what has changed while a copy was on its way is asked for once more', async () => {
  const app = await openApp();
  const slow = Promise.withResolvers<unknown>();
  const held = { items: [itemOf(1, { saleState: 'reserved' })], next: null };
  const api = apiWith([], { [ITEMS]: (_, count) => (count === 1 ? slow.promise : held) });
  const opened = app.openCopy(api.call, 'shop');
  await vi.waitUntil(() => api.routes().includes(ITEMS));
  app.mustReload(); // somebody has accepted an offer
  slow.resolve({ items: [itemOf(1)], next: null });
  await opened;
  await vi.waitUntil(() => !app.presentCopy().isLoading);
  expect(app.presentCopy().items[0]?.saleState).toBe('reserved');
  expect(api.routes().filter((route) => route === ITEMS)).toHaveLength(2);
});

test('a phone that is slow at the start does not go back to the shop of before', async () => {
  await (await openApp()).openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  const app = await openApp();
  phone.isAsleep = true;
  await app.openCopy(apiWith([[itemOf(1)]]).call, 'shop');
  phone.isAsleep = false;
  await app.openCopy(apiWith([[itemOf(7, { sellerId: 'other' })]]).call, 'other');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(idsOf(app.presentCopy().items)).toEqual(['item-7']);
});

test('only an offer that holds the card now is a hold', async () => {
  const { holdsOf } = await openApp();
  const deal = (status: string, hold: object | null) =>
    ({ id: status, itemId: 'a', amountCents: 1, status, hold }) as never;
  expect(
    idsOf(
      holdsOf([
        deal('accepted', { isActive: true }),
        deal('accepted', { isActive: false }),
        deal('accepted', null),
        deal('open', null),
      ]),
    ),
  ).toEqual(['accepted']);
});
