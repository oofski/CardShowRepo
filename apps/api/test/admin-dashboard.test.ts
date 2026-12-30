import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  auditLog,
  changeRequests,
  type itemPhotos,
  items,
  offers,
  sales,
  sellerAccounts,
  users,
  waitlist,
} from '@app/db';
import { lastDays } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { outcomeOf, removeAll } from './permission-table.ts';
import { AT_BOOTH, DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

// What the owner sees, and what they want to be different. Who may see it is in permission-rows/dashboard.ts.

const DALLAS = 'America/Chicago';
const AUCKLAND = 'Pacific/Auckland';

let api: TestApi;
let admin: Person;
const logs: string[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { adminsNeedSecondFactor: true, logs });
});
beforeEach(async () => {
  await removeAll(api);
  admin = await addAdmin();
});
afterAll(() => api.close());

const addAdmin = () => api.addPerson({ hasSecondFactor: true }, { isAdmin: true });

interface Numbers {
  newPeople: number;
  newShops: number;
  listed: number;
  offers: number;
  sales: number;
  salesCents: number;
}
interface Business {
  from: string;
  to: string;
  period: Numbers;
  before: Numbers;
  slots: (Numbers & { from: string; to: string })[];
  now: {
    forSale: { count: number; askCents: number; withoutPrice: number };
    people: number;
    shops: number;
    waitlist: number;
  };
  topShops: { handle: string; displayName: string; sales: number; salesCents: number }[];
  show: { id: string; isOn: boolean; boothCount: number } | null;
}
async function ask(days = '30', zone = DALLAS): Promise<Business> {
  const query = new URLSearchParams({ days, zone });
  const answer = await api.call(admin, 'GET', `/v1/admin/business?${query.toString()}`);
  expect(answer.statusCode).toBe(200);
  return answer.json<Business>();
}
const NOTHING: Numbers = {
  newPeople: 0,
  newShops: 0,
  listed: 0,
  offers: 0,
  sales: 0,
  salesCents: 0,
};

/** Accounts and shops of before all the days that a test looks at, so that they are in no number of a period. */
const LONG_AGO = new Date(Date.now() - 400 * DAY);
async function addShop(displayName = 'Dallas Cards') {
  const owner = await api.addPerson({}, { displayName, createdAt: LONG_AGO });
  const sellerId = await api.addSeller(owner, { createdAt: LONG_AGO });
  return { owner, sellerId };
}
async function sellAt(
  shop: { owner: Person; sellerId: string },
  soldAt: Date,
  priceCents = 1_000,
): Promise<void> {
  const itemId = await api.addItem(shop.sellerId, { saleState: 'completed', costCents: 777 });
  await api.db.insert(sales).values({
    id: randomUUID(),
    itemId,
    sellerId: shop.sellerId,
    soldBy: shop.owner.id,
    priceCents,
    soldAt,
    ...AT_BOOTH,
  });
}
/** The first and the last moment of the days of a period. */
function edgesOf(days: number, zone: string) {
  const [slot] = lastDays({ days, step: days }, zone, new Date());
  if (slot === undefined) throw new Error('No days');
  return { first: slot.startsAt, last: new Date(slot.endsAt.getTime() - 1) };
}
const oneMomentBefore = (date: Date) => new Date(date.getTime() - 1);

describe('the business', () => {
  it('has all its numbers when nothing has happened yet, and every day is there', async () => {
    const business = await ask();
    expect(business.period).toEqual({ ...NOTHING, newPeople: 1 }); // the admin
    expect(business.before).toEqual(NOTHING);
    expect(business.slots).toHaveLength(30);
    expect(business.slots.slice(0, -1).every((slot) => slot.newPeople === 0)).toBe(true);
    expect(business.slots.at(-1)).toEqual({
      from: business.to,
      to: business.to,
      ...NOTHING,
      newPeople: 1,
    });
    expect(business.now).toEqual({
      forSale: { count: 0, askCents: 0, withoutPrice: 0 },
      people: 1,
      shops: 0,
      waitlist: 0,
    });
    expect(business.topShops).toEqual([]);
    expect(business.show).toBeNull();
  });

  it('puts a sale on its day in the place where the owner is', async () => {
    const shop = await addShop();
    const { first } = edgesOf(5, DALLAS); // midnight in Dallas, four days ago
    await sellAt(shop, first, 2_000);
    await sellAt(shop, oneMomentBefore(first), 500);
    const daysWith = ({ slots }: Business) =>
      slots.flatMap((slot, index) =>
        slot.sales > 0 ? [[index, slot.sales, slot.salesCents]] : [],
      );
    expect(daysWith(await ask('7', DALLAS))).toEqual([
      [1, 1, 500],
      [2, 1, 2_000],
    ]);
    // There it was the same day for both of them.
    const inAuckland = daysWith(await ask('7', AUCKLAND));
    expect(inAuckland).toHaveLength(1);
    expect(inAuckland[0]?.slice(1)).toEqual([2, 2_500]);
  });

  it.each(['7', '30', '90'])('counts %s days, and as many before them', async (days) => {
    const shop = await addShop();
    const { first, last } = edgesOf(Number(days), DALLAS);
    const [beforeThat] = lastDays(
      { days: 2 * Number(days), step: Number(days) },
      DALLAS,
      new Date(),
    );
    if (beforeThat === undefined) throw new Error('No days');
    await sellAt(shop, last, 100);
    await sellAt(shop, first, 200);
    await sellAt(shop, oneMomentBefore(first), 1_000);
    await sellAt(shop, beforeThat.startsAt, 5_000);
    await sellAt(shop, oneMomentBefore(beforeThat.startsAt), 9_000);

    const { period, before, slots, from, to } = await ask(days);
    expect(period).toMatchObject({ sales: 2, salesCents: 300 });
    expect(before).toMatchObject({ sales: 2, salesCents: 6_000 });
    expect([slots[0]?.salesCents, slots.at(-1)?.salesCents]).toEqual([200, 100]);
    expect([slots[0]?.from, slots.at(-1)?.to]).toEqual([from, to]);
    expect(slots).toHaveLength({ 7: 7, 30: 30, 90: 13 }[days] ?? 0);
  });

  it('counts a sale when it was paid, and not any more when the money went back', async () => {
    const { sellerId } = await addShop();
    const sold = ['sold', 'shipped', 'delivered', 'disputed', 'completed'] as const;
    for (const state of [...sold, 'reserved', 'refunded', 'cancelled'] as const) {
      await api.addOnlineSale(await api.addItem(sellerId), { state, priceCents: 10_000 });
    }
    // The shipping is no part of it.
    await api.addOnlineSale(await api.addItem(sellerId), {
      priceCents: 10_000,
      shippingPaidBy: 'buyer',
      shippingCents: 500,
    });
    const { period, topShops } = await ask('7');
    expect(period).toMatchObject({ sales: 6, salesCents: 60_000 });
    expect(topShops).toMatchObject([{ sales: 6, salesCents: 60_000 }]);
  });

  it('counts new people, new shops, and cards on the day when they were first for sale', async () => {
    const yesterday = new Date(edgesOf(1, DALLAS).first.getTime() - 60_000);
    const owner = await api.addPerson({}, { createdAt: yesterday });
    const sellerId = await api.addSeller(owner, { createdAt: yesterday });
    const once = { visibility: 'live', firstListedAt: yesterday } as const;
    await api.addItem(sellerId, once);
    await api.addItem(sellerId, { ...once, saleState: 'completed' });
    await api.addItem(sellerId); // nobody else has ever seen it
    const { slots } = await ask('7');
    expect(slots.at(-2)).toMatchObject({ newPeople: 1, newShops: 1, listed: 2 });
    expect(slots.at(-1)).toMatchObject({ newPeople: 1, newShops: 0, listed: 0 }); // the admin
  });

  it('counts an offer once, however often the two answer each other', async () => {
    const { sellerId } = await addShop();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const buyer = await api.addPerson({}, { createdAt: LONG_AGO });
    const parentOfferId = await api.addOffer(itemId, { buyerId: buyer.id, status: 'countered' });
    await api.addOffer(itemId, { buyerId: buyer.id, parentOfferId, madeBy: 'seller' });
    // A seller has accepted a bid. Nobody has made an offer.
    const bidId = await api.addBid({
      status: 'accepted',
      endedAt: new Date(),
      buyerId: buyer.id,
    });
    const { offerId } = await api.addOnlineSale(await api.addItem(sellerId), { buyerId: buyer.id });
    await api.db.update(offers).set({ bidId }).where(eq(offers.id, offerId));
    expect((await ask('7')).period.offers).toBe(1);
  });

  it('says what is there now, without what nobody can find', async () => {
    const [{ sellerId }, locked] = [await addShop(), await addShop()];
    const live = { visibility: 'live', priceCents: 42_000 } as const;
    await api.addItem(sellerId, live);
    await api.addItem(sellerId, { visibility: 'next_show', priceCents: 8_000 });
    await api.addItem(sellerId, { visibility: 'live', priceCents: null });
    await api.addItem(sellerId, { visibility: 'teaser', priceCents: 99_900 }); // its price is a secret
    await api.addItem(sellerId, { ...live, saleState: 'completed' });
    await api.addItem(sellerId, { priceCents: 5_000 });
    await api.addItem(locked.sellerId, live);
    await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, locked.owner.id));
    await api.db
      .insert(waitlist)
      .values({ email: 'pat@example.com', sells: true, buys: true, runsShows: false });
    expect((await ask()).now).toEqual({
      forSale: { count: 4, askCents: 50_000, withoutPrice: 2 },
      people: 3,
      shops: 2,
      waitlist: 1,
    });
  });

  it('names the five shops with the most sales, and nothing that only they may know', async () => {
    const today = new Date();
    for (const [name, prices] of Object.entries({
      One: [100],
      Two: [100, 100],
      Three: [500],
      Four: [1_000, 1_000],
      Five: [300, 300, 300],
      Six: [200],
    })) {
      const shop = await addShop(name);
      for (const price of prices) await sellAt(shop, today, price);
    }
    await sellAt(await addShop('Long ago'), new Date(Date.now() - 40 * DAY), 90_000);
    const answer = await ask();
    expect(answer.topShops.map((shop) => [shop.displayName, shop.sales, shop.salesCents])).toEqual([
      ['Five', 3, 900],
      ['Four', 2, 2_000],
      ['Two', 2, 200],
      ['Three', 1, 500],
      ['Six', 1, 200],
    ]);
    expect(Object.keys(answer.topShops[0] ?? {}).toSorted()).toEqual([
      'displayName',
      'handle',
      'sales',
      'salesCents',
    ]);
    // The handles of a test are made at random, and one can have any of these in it.
    const words = JSON.stringify(answer, (key, value: unknown) => (key === 'handle' ? '' : value));
    expect(words).not.toMatch(/cost|profit|fee|777/i);
  });

  it('shows the show that is on, or else the next one that takes place', async () => {
    const at = (days: number) => new Date(Date.now() + days * DAY);
    await api.addShow({ startsAt: at(-9), endsAt: at(-8) });
    await api.addShow({ startsAt: at(1), endsAt: at(2), cancelledAt: new Date() });
    const next = await api.addShow({ startsAt: at(3), endsAt: at(4) });
    await api.addBooth(next, (await addShop()).sellerId);
    await api.addBooth(next, (await addShop()).sellerId);
    expect((await ask()).show).toMatchObject({ id: next, isOn: false, boothCount: 2 });
    const present = await api.addShow({ startsAt: at(-1), endsAt: at(1) });
    expect((await ask()).show).toMatchObject({ id: present, isOn: true, boothCount: 0 });
  });

  it.each([
    ['?zone=America/Chicago&days=8', '/days'],
    ['?zone=America/Chicago&weeks=2', '/'],
    ['?days=7', '/zone'],
    ['?zone=EST', '/zone'],
    ['?zone=Nowhere/Town', '/zone'],
    ["?zone=America/Chicago'", '/zone'],
  ])('refuses %s', async (query, path) => {
    const answer = await api.call(admin, 'GET', `/v1/admin/business${query}`);
    expect(outcomeOf(answer)).toBe('400 invalid_request');
    const { details } = answer.json<{ error: { details: { path: string }[] } }>().error;
    expect(details.map((one) => one.path)).toEqual([path]);
  });
});

describe('the operations', () => {
  const look = async () =>
    (await api.call(admin, 'GET', '/v1/admin/operations')).json<{
      status: object;
      photos: object;
    }>();

  it('say the same as the monitor, and how far the photos are', async () => {
    const status = await api.app.inject('/status');
    expect(await look()).toEqual({
      status: status.json<object>(),
      photos: { working: 0, oldestAt: null, refused: 0, storedBytes: 0 },
    });

    const itemId = await api.addItem((await addShop()).sellerId);
    const ago = (days: number) => new Date(Date.now() - days * DAY);
    const oldest = ago(0.01);
    const add = (values: Partial<typeof itemPhotos.$inferInsert>) =>
      api.addPhoto(itemId, { kind: 'other', ...values });
    await add({ storedBytes: 2_000_000_000 });
    await add({ storedBytes: 2_000_000_000 });
    await add({ status: 'processing', updatedAt: new Date(), storedBytes: 5 });
    await add({ status: 'processing', updatedAt: oldest });
    await add({ status: 'waiting', updatedAt: ago(1) }); // nobody has sent it yet
    await add({ status: 'rejected', updatedAt: ago(6) });
    await add({ status: 'rejected', updatedAt: ago(8) });
    expect((await look()).photos).toEqual({
      working: 2,
      oldestAt: oldest.toISOString(),
      refused: 1,
      storedBytes: 4_000_000_005,
    });
  });
});

interface Change {
  id: string;
  text: string;
  place: string;
  state: string;
  version: string | null;
  answer: string | null;
  madeBy: { handle: string };
}
const SECRET = 'the words of the owner are private';
const wish = (text = SECRET, place = 'both') => ({ clientId: randomUUID(), text, place });
const sendAs = (
  who: Person,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
) => api.call(who, method, `/v1/admin/changes${path}`, body);
async function addWish(text?: string, place?: string): Promise<Change> {
  const answer = await sendAs(admin, 'POST', '', wish(text, place));
  expect(answer.statusCode).toBe(201);
  return answer.json<Change>();
}
async function change(id: string, body: Record<string, unknown>): Promise<Change> {
  const answer = await sendAs(admin, 'PATCH', `/${id}`, body);
  expect([body, outcomeOf(answer)]).toEqual([body, 200]);
  return answer.json<Change>();
}
const list = async (query = '') => {
  const answer = await api.call(admin, 'GET', `/v1/admin/changes${query}`);
  expect(answer.statusCode).toBe(200);
  return answer.json<{ changes: Change[]; next: string | null }>();
};
const history = () =>
  api.db.select().from(auditLog).where(eq(auditLog.entity, 'change')).orderBy(auditLog.createdAt);

describe('what the owner wants to be different', () => {
  it('is in the list once, also when the same request comes twice', async () => {
    const body = wish('A larger button\n\nand a bell', 'phone');
    const [first, second] = [
      await sendAs(admin, 'POST', '', body),
      await sendAs(admin, 'POST', '', body),
    ];
    expect([first.statusCode, second.statusCode]).toEqual([201, 200]);
    expect(second.json()).toEqual(first.json());
    expect(first.json()).toMatchObject({
      text: 'A larger button\n\nand a bell',
      place: 'phone',
      state: 'new',
      version: null,
      answer: null,
      madeBy: { handle: admin.handle },
    });
    const both = await Promise.all(
      [1, 2, 3, 4].map(() => sendAs(admin, 'POST', '', { ...body, clientId: admin.id })),
    );
    expect(both.map((one) => String(one.statusCode)).toSorted()).toEqual([
      '200',
      '200',
      '200',
      '201',
    ]);
    expect((await list()).changes).toHaveLength(2);
    expect(await history()).toHaveLength(2);
    // The id of somebody else is no key to what they wrote.
    const other = await sendAs(await addAdmin(), 'POST', '', body);
    expect(other.statusCode).toBe(201);
    expect(other.json<Change>().id).not.toBe(first.json<Change>().id);
  });

  it.each([
    ['nothing', { text: ' \n ' }, '/text'],
    ['a book', { text: 'a'.repeat(2_001) }, '/text'],
    ['another place', { place: 'watch' }, '/place'],
    ['a state', { state: 'live' }, '/'],
  ])('is not %s', async (_what, body, path) => {
    const answer = await sendAs(admin, 'POST', '', { ...wish(), ...body });
    expect(outcomeOf(answer)).toBe('400 invalid_request');
    const { details } = answer.json<{ error: { details: { path: string }[] } }>().error;
    expect(details.map((one) => one.path)).toContain(path);
    expect(await api.db.$count(changeRequests)).toBe(0);
  });

  it('can be 2,000 letters long', async () => {
    expect((await addWish('a'.repeat(2_000))).text).toHaveLength(2_000);
  });

  it('stands in the list with the open ones first, and the newest first, page by page', async () => {
    const all: Change[] = [];
    for (let n = 0; n < 6; n += 1) all.push(await addWish(`Wish ${n}`));
    const idOf = (n: number) => all[n]?.id ?? '';
    await change(idOf(5), { state: 'live', version: '1.2.0' });
    await change(idOf(3), { state: 'later' });
    await change(idOf(1), { state: 'doing' });
    const order = ['Wish 4', 'Wish 2', 'Wish 1', 'Wish 0', 'Wish 5', 'Wish 3'];
    const textsOf = ({ changes }: { changes: Change[] }) => changes.map(({ text }) => text);
    expect(textsOf(await list())).toEqual(order);
    for (const limit of [1, 2, 3, 4, 5, 6]) {
      const read: string[] = [];
      let after: string | null = '';
      while (after !== null) {
        const page = await list(`?limit=${limit}${after && `&after=${after}`}`);
        read.push(...textsOf(page));
        after = page.next;
      }
      expect(read).toEqual(order);
    }
    for (const after of ['x', 'oabc', 'c', 'z' + (await list('?limit=1')).next?.slice(1)]) {
      const answer = await api.call(admin, 'GET', `/v1/admin/changes?after=${after}`);
      expect(outcomeOf(answer)).toBe('400 invalid_request');
    }
  });

  it('can be corrected and taken back as long as nobody has begun', async () => {
    const { id } = await addWish('A larger buton');
    expect(await change(id, { text: 'A larger button', place: 'computer' })).toMatchObject({
      text: 'A larger button',
      place: 'computer',
    });
    await change(id, { state: 'doing' });
    for (const body of [
      { text: 'A smaller one' },
      { place: 'phone' },
      { state: 'new', text: 'x' },
    ]) {
      expect(outcomeOf(await sendAs(admin, 'PATCH', `/${id}`, body))).toBe('409 change_not_new');
    }
    // The answer to the correction got lost, and it comes once more.
    await change(id, { text: 'A larger button', place: 'computer' });
    expect(outcomeOf(await sendAs(admin, 'DELETE', `/${id}`))).toBe('409 change_not_new');
    expect((await list()).changes).toMatchObject([{ text: 'A larger button', state: 'doing' }]);

    await change(id, { state: 'new' });
    expect(outcomeOf(await sendAs(admin, 'DELETE', `/${id}`))).toBe(204);
    expect(outcomeOf(await sendAs(admin, 'DELETE', `/${id}`))).toBe('404 not_found');
    expect(outcomeOf(await sendAs(admin, 'PATCH', `/${id}`, { place: 'both' }))).toBe(
      '404 not_found',
    );
    expect((await list()).changes).toEqual([]);
  });

  it('is live in a version, and in none otherwise', async () => {
    const { id } = await addWish();
    const refused = async (body: Record<string, unknown>) => {
      const answer = await sendAs(admin, 'PATCH', `/${id}`, body);
      expect(outcomeOf(answer)).toBe('400 invalid_request');
      return answer.json<{ error: { details: { path: string; issue: string }[] } }>().error.details;
    };
    expect(await refused({ state: 'live' })).toEqual([{ path: '/version', issue: 'required' }]);
    expect(await refused({ version: '1.2.0' })).toEqual([
      { path: '/version', issue: 'only_when_live' },
    ]);
    expect(await refused({ state: 'live', version: 'soon' })).toMatchObject([{ path: '/version' }]);
    expect(await refused({})).toMatchObject([{ path: '/' }]);
    const live = { state: 'live', version: '1.2.0', answer: 'It is larger now.' };
    expect(await change(id, live)).toMatchObject(live);
    expect(await change(id, { version: '1.2.1' })).toMatchObject({ version: '1.2.1' });
    expect(await change(id, { state: 'doing' })).toMatchObject({ version: null });
    expect(await change(id, { answer: null })).toMatchObject({ answer: null, state: 'doing' });
  });

  it('is read and marked with the SQL of the RUNBOOK', async () => {
    const page = await readFile(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
    const [, part = ''] = page.split('## Changes that the owner asks for\n');
    const [find = '', begin = '', end = ''] = Array.from(
      (part.split('\n## ')[0] ?? '').matchAll(/```sql\n(.*?)```/gs),
      ([, sql = '']) => sql,
    );
    const { id } = await addWish('A larger button');
    await addWish('A bell');
    await change((await addWish('Done before')).id, { state: 'live', version: '1.1.0' });
    const run = (sql: string) => api.database.query(sql.replaceAll('<id>', id));
    expect(await run(find)).toMatchObject([
      { id, text: 'A larger button', state: 'new', place: 'both' },
      { text: 'A bell' },
    ]);
    await run(begin);
    await run(begin); // a second time changes nothing
    expect(await run(find)).toMatchObject([{ id, state: 'doing' }, { state: 'new' }]);
    await run(end.replace('<1.2.0>', '1.2.0').replace('<what is different now>', 'It is larger.'));
    const [mine] = (await list()).changes.filter((one) => one.id === id);
    expect(mine).toMatchObject({ state: 'live', version: '1.2.0', answer: 'It is larger.' });
    const mineOnly = (await history()).filter(({ entityId }) => entityId === id);
    expect(mineOnly.map(({ after }) => after)).toEqual([
      { place: 'both' },
      { state: 'doing' },
      { state: 'live', version: '1.2.0' },
    ]);
  });

  it('is in no log and not in the history, which says who did what', async () => {
    const answered = 'the answer to the owner is private';
    const { id } = await addWish();
    await change(id, { text: `${SECRET}, all of them`, place: 'phone' });
    await change(id, { state: 'doing', answer: answered });
    await change(id, { state: 'doing', answer: answered }); // nothing new
    await sendAs(admin, 'PATCH', `/${id}`, { text: `${SECRET} again` }); // refused
    await list();
    await change(id, { state: 'new' });
    await sendAs(admin, 'DELETE', `/${id}`);
    const entries = await history();
    expect(entries.map(({ action, before, after }) => [action, before, after])).toEqual([
      ['change.asked', null, { place: 'both' }],
      [
        'change.updated',
        { text: 'not kept here', place: 'both' },
        { text: 'not kept here', place: 'phone' },
      ],
      [
        'change.updated',
        { state: 'new', answer: null },
        { state: 'doing', answer: 'not kept here' },
      ],
      ['change.updated', { state: 'doing' }, { state: 'new' }],
      ['change.deleted', { place: 'phone' }, null],
    ]);
    expect(new Set(entries.map(({ actorId }) => actorId))).toEqual(new Set([admin.id]));
    for (const text of [logs.join('\n'), JSON.stringify(await api.db.select().from(auditLog))]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(answered);
    }
    expect(logs.length).toBeGreaterThan(10); // or nothing would be in them anyway
    expect(await api.db.$count(items)).toBe(0);
    expect(await api.db.$count(sellerAccounts)).toBe(0);
  });
});
