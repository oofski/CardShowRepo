import { setTimeout as pause } from 'node:timers/promises';

import type { Page, Route } from '@playwright/test';

import {
  keepOn,
  photoOf,
  readEntries,
  saleOf,
  slabOf,
  takePhoto,
} from '../../apps/web/test/stock-waiting.ts';
import type { AddEntry, Entry, SaleEntry } from '../../apps/web/src/offline/entries.ts';
import { expect, type Person, reopen, test } from './person.ts';

/**
 * Two people share a phone at a show, and everything goes wrong at random: answers get lost, the API is busy or says
 * "not now", the phone is switched off, more tabs are open, one signs out and the other one in. In the end the API has
 * each card, each photo and each sale once, as it was typed, and in the name of whoever typed it.
 *
 *   RANDOM_SEED=7 npx playwright test test/app/waiting-random.spec.ts      the same dice again
 *   RANDOM_TIMES=10 npx playwright test test/app/waiting-random.spec.ts    ten times as much of it
 */
const SEED = Number(process.env['RANDOM_SEED'] ?? 20_261_227);
const TIMES = Number(process.env['RANDOM_TIMES'] ?? 1);
const CARDS = 8 * TIMES;
const SWITCHED_OFF = 5 * TIMES;

/** Mulberry32: small, and the same numbers for the same seed. */
function throwDice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Luck = 'good' | 'lost' | 'busy' | 'not now' | 'broken' | 'no way';
const LUCK: [Luck, number][] = [
  ['good', 0.5],
  ['lost', 0.2],
  ['busy', 0.1],
  ['not now', 0.08],
  ['broken', 0.02],
  ['no way', 0.1],
];
const SAYS = {
  busy: { status: 503, code: 'unavailable' },
  'not now': { status: 429, code: 'too_many_requests' },
  broken: { status: 500, code: 'internal_error' },
};

test('everything goes wrong at random, and nothing is missing, there twice or somebody else’s', async ({
  people,
  world,
  realPhone,
}, { annotations }) => {
  test.setTimeout(240_000 * TIMES); // half a minute on a machine that has nothing else to do
  annotations.push({ type: 'seed', description: String(SEED) });
  console.log(`Seed ${SEED}, times ${TIMES}`); // oxlint-disable-line eslint/no-console -- to run it again
  const began = Date.now();
  const random = throwDice(SEED);
  const below = (most: number) => Math.floor(random() * most);
  const isLikely = (chance: number) => random() < chance;

  // ---- Two people, each with a shop, and what they do without a connection

  const owner = await people.addSeller();
  const guest = await people.addSeller();
  const sessions = new Map([
    [owner.id, await owner.signIn()],
    [guest.id, await guest.signIn()],
  ]);
  const photo = await takePhoto();
  /** What each entry is about, with the price that its person has typed last. */
  const wanted = new Map<string, { person: Person; entry: Entry; cents: number }>();
  /**
   * What belongs to one card comes at once. keep() knows a card by the id of the API as soon as there is one, and
   * keepOn() does not: after a change of person a photo would wait for a card that the phone has forgotten.
   */
  async function work(person: Person): Promise<Entry[][]> {
    const cents = () => 1_000 + below(90_000);
    const soldAt = () => new Date(Date.now() - below(5 * 3_600_000)).toISOString();
    const all: Entry[][] = [];
    for (let at = 0; at < CARDS; at += 1) {
      const card = slabOf(person, { priceCents: cents() });
      const entries: Entry[] = [card];
      all.push(entries);
      const isSold = isLikely(0.4);
      if (!isSold || isLikely(0.5)) {
        for (const side of ['front', 'back'] as const) {
          entries.push(photoOf(person, { addId: card.id }, side, photo.length));
        }
      }
      const body = { priceCents: cents(), showId: null, soldAt: soldAt() };
      if (isSold) entries.push(saleOf(person, { addId: card.id }, body));
      if (at % 2 === 0) {
        const { id } = await people.addItem(person);
        all.push([saleOf(person, { itemId: id }, { ...body, priceCents: cents() })]);
      }
    }
    for (const entry of all.flat()) {
      const price = entry.kind === 'photo' ? 0 : (entry.body.priceCents ?? 0);
      wanted.set(entry.id, { person, entry, cents: price });
    }
    return all;
  }
  const things = [...(await work(owner)), ...(await work(guest))];

  // ---- The connection

  let asked = 0;
  let underWay = 0;
  let isFair = false;
  const happened: Record<string, number> = {};
  const count = (what: string) => {
    happened[what] = (happened[what] ?? 0) + 1;
  };
  /** Sent in the name of somebody else. */
  const mistaken: string[] = [];
  /** When it reaches 0, the battery is empty, in the middle of whatever is going on. */
  let untilOff = 6 + below(10);

  function lookAt(route: Route): void {
    const request = route.request();
    const [, claims = ''] = (request.headers()['authorization'] ?? '').split('.');
    if (claims === '') return;
    const { sub } = JSON.parse(Buffer.from(claims, 'base64url').toString()) as { sub: string };
    const { clientId } = (request.postDataJSON() ?? {}) as { clientId?: string };
    const person = clientId === undefined ? undefined : wanted.get(clientId)?.person;
    if (person !== undefined && person.id !== sub) mistaken.push(request.url());
  }
  async function pass(route: Route): Promise<void> {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const isOurs = request.url().startsWith(world.apiUrl);
    if (isOurs && request.method() === 'POST') lookAt(route);
    untilOff -= 1;
    asked += 1;
    let dice = random();
    const luck = isFair ? 'good' : (LUCK.find(([, chance]) => (dice -= chance) < 0)?.[0] ?? 'good');
    count(luck);
    underWay += 1;
    try {
      if (luck === 'no way') return await route.abort('connectionfailed');
      if (luck === 'good') return await route.fulfill({ response: await route.fetch() });
      if (luck === 'lost') {
        await route.fetch();
        return await route.abort('connectionreset');
      }
      const { status, code } = SAYS[luck];
      return await route.fulfill({
        status,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'date, retry-after, x-request-id',
          'retry-after': '2',
        },
        ...(isOurs
          ? { json: { error: { code, message: 'By the dice', requestId: 'dice' } } }
          : { body: 'A page of somebody else' }),
      });
    } catch {
      // The phone was switched off meanwhile, or the page is gone.
    } finally {
      underWay -= 1;
    }
  }

  // ---- The phone

  const phone = await realPhone(sessions.get(owner.id));
  let present = owner;
  const tabs = () => phone.page().context().pages();
  async function switchOn(): Promise<void> {
    const first = await phone.switchOn('/waiting');
    const context = first.context();
    await context.clock.install();
    const isOfQueue = (url: URL) =>
      /^\/v1\/(settings|items(\/.*(mark-sold|photos.*))?)$/.test(url.pathname) ||
      url.href.startsWith(`${world.storageUrl}/object/upload/`);
    await context.route(isOfQueue, pass);
    await first.reload();
    // The browser writes down who is signed in a few seconds later, so it can be the one from before.
    const session = await first.evaluate(() => localStorage.getItem('session'));
    present = session?.includes(guest.id) ? guest : owner;
  }
  /** The first tab. There is always one. */
  const page = (): Page => {
    const [first] = tabs();
    if (first === undefined) throw new Error('No tab is open');
    return first;
  };
  let patience = 200;
  /**
   * Some seconds pass on the phone, fewer than the app gives to any request, and what is under way comes to its end. A
   * slow machine gets more real time whenever the phone has not even asked for something.
   */
  async function wait(): Promise<void> {
    const before = asked;
    await Promise.all(tabs().map((tab) => tab.clock.fastForward(2_500).catch(() => {})));
    const until = Date.now() + patience;
    while (asked === before && Date.now() < until) await pause(20);
    patience = asked === before ? Math.min(patience * 2, 5_000) : 200;
    for (let last = -1; last !== asked || underWay > 0; await pause(60)) last = asked;
  }
  async function changePerson(): Promise<void> {
    present = present === owner ? guest : owner;
    const text = JSON.stringify(sessions.get(present.id));
    // The other tabs notice it, and begin anew by themselves.
    await page().evaluate((session) => localStorage.setItem('session', session), text);
    await page().goto('/waiting');
    count('another person');
  }
  /** The app says when a sale has gone out while its price was typed, and nothing else can be tapped before that is read. */
  async function readMessage(): Promise<void> {
    const button = page().getByRole('button', { name: 'All right' });
    if (await button.isVisible()) await button.click();
  }
  /** Changes the price of a sale that has not gone out yet. */
  async function changePrice(): Promise<void> {
    await readMessage();
    const button = page().getByRole('button', { name: 'Change', exact: true }).last();
    const sheet = page().getByRole('dialog', { name: 'Change the sale' });
    // It can have gone out by now, or be about to.
    await button.click({ timeout: 1_000 }).catch(() => {});
    if (await sheet.isVisible()) {
      const cents = 100_000 + below(1_000) * 100;
      // This tab keeps it back now. In this browser the others are in front too, and one of them can still send it: then
      // the sheet goes, and its field with it.
      await expect(async () => {
        if (await sheet.isHidden()) return;
        await sheet.getByLabel('Sold for').fill(String(cents / 100), { timeout: 2_000 });
        await sheet.getByRole('button', { name: /^Yes, sold/ }).click({ timeout: 2_000 });
        await expect(sheet).toBeHidden({ timeout: 2_000 });
      }).toPass();
      count('another price');
    } else await page().reload();
    // Whatever the phone says now is what the API has to have in the end.
    for (const entry of await readEntries(page())) {
      const known = wanted.get(entry.id);
      if (entry.kind === 'sale' && known) known.cents = entry.body.priceCents;
    }
  }

  await switchOn();
  let timesOff = 0;
  const left = async () => {
    const waiting = (await readEntries(page())).filter(({ state }) => state !== 'done');
    // These come from the dice: three times broken, or a photo that did not get through ten times. Every other question
    // would be a mistake of the app.
    const byDice = new Set(['internal_error', 'not_uploaded']);
    const codes = waiting.flatMap(({ problem }) => problem?.code ?? []);
    expect(codes.filter((code) => !byDice.has(code))).toEqual([]);
    return waiting;
  };
  // They come one after the other, while the first ones are on their way already.
  while (things.length > 0) {
    await keepOn(page(), things.splice(0, 1 + below(3)).flat(), photo);
    if (isLikely(0.3)) await changePrice();
    await wait();
    if (isLikely(0.2)) await changePerson();
    if (tabs().length < 3 && isLikely(0.2)) {
      await (await page().context().newPage()).goto('/waiting');
      count('another tab');
    }
    if (untilOff <= 0 && timesOff < SWITCHED_OFF) {
      await phone.switchOff();
      await switchOn();
      timesOff += 1;
      untilOff = 6 + below(12);
    }
  }
  for (let rounds = 0; ; rounds += 1) {
    const waiting = await left();
    if (waiting.length === 0) break;
    // Whatever the dice say, it has to end, also on a machine that has much else to do. From then on all of it goes out at
    // once, so the battery is empty for the last time before that.
    const isLate = rounds > 120 * TIMES || Date.now() - began > 45_000 * TIMES;
    isFair = isLate && timesOff === SWITCHED_OFF;
    if (rounds > 600 * TIMES) {
      const what = waiting.map(({ kind, state, tries }) => `${kind} ${state} ${tries}`);
      throw new Error(`Still there: ${what.join(', ')}`);
    }
    const mine = waiting.filter(({ userId }) => userId === present.id);
    if (mine.length === 0 || isLikely(0.05)) await changePerson();
    await readMessage();
    const again = page().getByRole('button', { name: 'Try again' }).first();
    if (mine.some(({ state }) => state === 'stuck'))
      await again.click({ timeout: 2_000 }).catch(() => {});
    await wait();
    const offLeft = SWITCHED_OFF - timesOff;
    if (offLeft > 0 && (untilOff <= 0 || waiting.length <= offLeft)) {
      await phone.switchOff();
      await switchOn();
      timesOff += 1;
      untilOff = 6 + below(12);
    }
  }
  const text = Object.entries({ ...happened, 'switched off': timesOff });
  console.log(text.map(([what, times]) => `${what} ${times}`).join(', ')); // oxlint-disable-line eslint/no-console

  // ---- What the API has now

  expect(mistaken).toEqual([]);
  expect(timesOff).toBe(SWITCHED_OFF);
  const all = [...wanted.values()];
  const adds = all.filter(
    (one): one is typeof one & { entry: AddEntry } => one.entry.kind === 'add',
  );
  const sales = all.filter(
    (one): one is typeof one & { entry: SaleEntry } => one.entry.kind === 'sale',
  );
  const shops = [owner.sellerId, guest.sellerId];

  const items = await world.query(
    `select id, seller_id as shop, cert_number as number, price_cents as cents, visibility
       from app.items where seller_id = any($1::uuid[]) and grade = '9'`,
    [shops],
  );
  expect(new Set(items.map(({ id: _id, ...item }) => JSON.stringify(item)))).toEqual(
    new Set(
      adds.map(({ person, entry, cents }) =>
        JSON.stringify({
          shop: person.sellerId,
          number: entry.body.slab?.certNumber,
          cents,
          visibility: 'private',
        }),
      ),
    ),
  );
  expect(items).toHaveLength(adds.length);

  const idOf = new Map(items.map(({ id, number }) => [number, String(id)]));
  /** Of a card that was new, by the number of its slab. */
  const itemOf = ({ item }: SaleEntry): string => {
    if ('itemId' in item) return item.itemId;
    const add = wanted.get(item.addId)?.entry;
    return (add?.kind === 'add' && idOf.get(add.body.slab?.certNumber)) || 'none';
  };
  const sold = await world.query(
    `select item_id as "itemId", price_cents as cents, sold_by as "soldBy", sold_at as "soldAt"
       from app.sales where seller_id = any($1::uuid[]) order by item_id`,
    [shops],
  );
  const byItem = (a: { itemId: unknown }, b: { itemId: unknown }) =>
    String(a.itemId) < String(b.itemId) ? -1 : 1;
  expect(sold.toSorted(byItem as never)).toEqual(
    sales
      .map(({ person, entry, cents }) => ({
        itemId: itemOf(entry),
        cents,
        soldBy: person.id,
        soldAt: new Date(entry.body.soldAt ?? 0),
      }))
      .toSorted(byItem),
  );

  // Photos of cards that were sold are not needed. Of all others each side is there once, and our worker could read it.
  const soldCards = new Set(sales.map(({ entry }) => 'addId' in entry.item && entry.item.addId));
  const photos = all.flatMap(({ entry }) => {
    if (entry.kind !== 'photo' || !('addId' in entry.item)) return [];
    if (soldCards.has(entry.item.addId)) return [];
    const add = wanted.get(entry.item.addId)?.entry;
    const number = add?.kind === 'add' ? add.body.slab?.certNumber : undefined;
    return [`${number} ${entry.side}`];
  });
  const arrived = () =>
    world.query(
      `select i.cert_number || ' ' || p.kind as photo from app.item_photos p
         join app.items i on i.id = p.item_id
         where i.seller_id = any($1::uuid[]) and i.sale_state = 'available' and p.status = 'ready'
         order by 1`,
      [shops],
    );
  await expect
    .poll(async () => (await arrived()).map(({ photo: one }) => one), { timeout: 30_000 })
    .toEqual(photos.toSorted((a, b) => (a < b ? -1 : 1)));
  const inTheMaking = await world.query(
    `select p.status from app.item_photos p join app.items i on i.id = p.item_id
       where i.seller_id = any($1::uuid[]) and p.status in ('processing', 'rejected')
         and i.sale_state = 'available'`,
    [shops],
  );
  expect(inTheMaking).toEqual([]);
});

test('a card that has arrived is in the list, also when the battery was empty in that very moment', async ({
  people,
}) => {
  const seller = await people.addSeller();
  const page = await seller.open('/inventory');
  await expect(page.getByText('Nothing here yet.')).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key.endsWith(':copy'))))
    .toBe(true);
  // Nothing more gets into the list on the disk, as if the phone was off as soon as the app wants to write there.
  await page.evaluate(() => {
    const nothing = () => {};
    const never = {
      objectStore: () => ({ put: nothing, delete: nothing, clear: nothing }),
      abort: nothing,
    };
    const begin = Reflect.get(IDBDatabase.prototype, 'transaction') as (
      ...how: unknown[]
    ) => unknown;
    Object.assign(IDBDatabase.prototype, {
      transaction(this: IDBDatabase, ...how: unknown[]) {
        if (this.name !== 'copy' || how[1] !== 'readwrite') return Reflect.apply(begin, this, how);
        Object.assign(globalThis, { isOff: true });
        return never;
      },
    });
  });
  const card = slabOf(seller);
  await keepOn(page, [card]);
  await page.waitForFunction(() => 'isOff' in globalThis);
  expect((await seller.ask('GET /v1/items')).items).toHaveLength(1);

  const next = await reopen(page);
  await expect.poll(async () => (await readEntries(next))[0]?.state).toBe('done');
  // Otherwise somebody adds it once more, and then there are two.
  await expect(next.getByRole('listitem').filter({ hasText: card.title })).toBeVisible();
});
