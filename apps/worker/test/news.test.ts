import { randomUUID } from 'node:crypto';

import {
  cards,
  items,
  notifications,
  sellerAccounts,
  sellerMembers,
  users,
  waitlist,
  wantItems,
  wantMatches,
} from '@app/db';
import { createFakeNotifier, type FakeNotifier } from '@app/providers/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { cleanNews, sendNews } from '../src/news.ts';
import type { NewsJobDependencies } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

let inventory: TestInventory;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
});
beforeEach(() => inventory.db.delete(notifications));
afterAll(() => inventory.close());

const { signal } = new AbortController();
const reportError = vi.fn<NewsJobDependencies['reportError']>();
beforeEach(() => reportError.mockReset());
const send = (...fakes: FakeNotifier[]) => {
  const { pool } = inventory;
  // It sends no jobs.
  const jobs = { send: () => Promise.reject(new Error('no')), stop: async () => {} };
  return sendNews({ pool, jobs, reportError, notifiers: fakes.map((one) => one.notifier) }, signal);
};

let people = 0;
async function addPerson(values: Partial<typeof users.$inferInsert> = {}) {
  people += 1;
  const id = randomUUID();
  const contacts = { email: `p${people}@example.com`, phone: `+1555000${1_000 + people}` };
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  const person = { id, handle: `person_${people}`, displayName: 'P', ...contacts, ...age };
  await inventory.db.insert(users).values({ ...person, ...values });
  return { ...person, ...values };
}
const minutes = (count: number) => new Date(Date.now() + count * 60_000);
type News = typeof notifications.$inferInsert;
async function add(userId: string, values: Partial<News> = {}) {
  const id = randomUUID();
  const about = { groupId: randomUUID(), refId: randomUUID(), kind: 'offer_accepted' } as const;
  await inventory.db
    .insert(notifications)
    .values({ id, userId, ...about, sendAt: new Date(), ...values });
  return id;
}
const waiting = () => inventory.db.$count(notifications, sql`${notifications.sendAt} is not null`);

describe('news.send', () => {
  it('sends one message to each person, and nothing twice', async () => {
    const [one, two] = [await addPerson(), await addPerson()];
    const newsId = await add(one.id);
    for (let count = 0; count < 5; count += 1) await add(two.id, { kind: 'item_cheaper' });
    const [email, sms] = [createFakeNotifier('email'), createFakeNotifier('sms')];
    await send(email, sms);
    await send(email, sms);
    const said = ({ sent }: FakeNotifier) =>
      sent.map(({ to, text }) => `${to}: ${text}`).toSorted();
    expect(said(email)).toEqual([
      `${one.email}: An offer was accepted`,
      `${two.email}: There are 5 new things in the app`,
    ]);
    expect(said(sms).map((text) => text.split(':')[0])).toEqual([one.phone, two.phone]);
    expect(new Set([...email.sent, ...sms.sent].map(({ key }) => key)).size).toBe(4);
    const byPerson = Object.fromEntries(email.sent.map((message) => [message.to, message]));
    expect([byPerson[String(one.email)], byPerson[String(two.email)]]).toMatchObject([
      { path: `/news?id=${newsId}`, validMinutes: 60 },
      { path: '/news', validMinutes: 60 },
    ]);
    expect(await waiting()).toBe(0);
  });

  it('sends nothing twice when several jobs run at once', async () => {
    const everyone = await Promise.all(Array.from({ length: 100 }, () => addPerson()));
    await Promise.all(everyone.map(({ id }) => add(id)));
    const email = createFakeNotifier('email');
    await Promise.all(Array.from({ length: 4 }, () => send(email)));
    const addresses = everyone.map((person) => String(person.email)).toSorted();
    expect(email.sent.map(({ to }) => to).toSorted()).toEqual(addresses);
  });

  it('says the same as the app, with the number and the side', async () => {
    const [ownerId] = await owner();
    await add(ownerId, { kind: 'offer_received', count: 3 });
    const email = createFakeNotifier('email');
    await send(email);
    const sellerId = await sellerOf(ownerId);
    await add(ownerId, { kind: 'sale_paid', sellerId });
    await send(email);
    expect(email.sent.map(({ text }) => text)).toEqual([
      '3 new offers',
      'A sale is paid. Send it now',
    ]);
  });

  it('sends nothing that is not due, late, read, or about something that they left', async () => {
    const [ownerId] = await owner();
    const sellerId = await sellerOf(ownerId);
    const [reader, out, silent] = [
      await addPerson(),
      await addPerson({ status: 'suspended' }),
      await addPerson({ email: null }),
    ];
    const later = await add(reader.id, { sendAt: minutes(1) });
    await add(reader.id, { sendAt: minutes(-61), happenedAt: minutes(-61) });
    await add(reader.id, { sendAt: null, readAt: new Date() });
    await add(reader.id, { sellerId }); // someone who does not work there any more
    const closed = randomUUID();
    await inventory.db.insert(sellerAccounts).values({ id: closed, ownerUserId: out.id });
    await inventory.db
      .insert(sellerMembers)
      .values({ sellerId: closed, userId: reader.id, role: 'staff' });
    await add(reader.id, { sellerId: closed }); // the shop of someone who is suspended
    await add(out.id);
    await add(silent.id);
    const email = createFakeNotifier('email');
    await send(email);
    expect(email.sent).toEqual([]);
    const rows = await inventory.db.select().from(notifications).orderBy(asc(notifications.sendAt));
    expect(rows.filter((row) => row.sendAt !== null).map(({ id }) => id)).toEqual([later]);

    // It waited for long, and then something new came. Or it was due long after it had happened.
    await add(reader.id, { sendAt: minutes(-300), happenedAt: minutes(-1) });
    await add(reader.id, { sendAt: minutes(-1), happenedAt: minutes(-24 * 60) });
    await send(email);
    expect(email.sent.map(({ text }) => text)).toEqual(['There are 2 new things in the app']);
  });

  it('goes on after an address that does not work, and says no more about it than a code', async () => {
    const person = await addPerson();
    for (const [mode, code] of [
      ['refused', 'no_such_address'],
      ['down', 'unavailable'],
    ] as const) {
      reportError.mockReset();
      await add(person.id);
      const [bad, good] = [createFakeNotifier('sms'), createFakeNotifier('email')];
      bad.mode = mode;
      await send(bad, good);
      await send(bad, good);
      expect(good.sent).toHaveLength(1);
      expect(reportError.mock.calls).toMatchObject([[{ code }, { queue: 'news.send' }]]);
      const report = reportError.mock.calls
        .flat()
        .map((part) => [String(part), JSON.stringify(part)]);
      const secrets = [person.phone, person.email, person.id, 'An offer', good.sent[0]?.key ?? '?'];
      for (const secret of secrets) expect(report.flat().join()).not.toContain(secret);
    }
  });

  it('empties its list without a service too, however long it is', async () => {
    const { id: userId } = await addPerson();
    const rows = Array.from({ length: 1_200 }, () => ({
      userId,
      kind: 'offer_accepted' as const,
      groupId: randomUUID(),
      refId: randomUUID(),
      sendAt: new Date(),
    }));
    await inventory.db.insert(notifications).values(rows);
    await send();
    expect(await waiting()).toBe(0);
    const email = createFakeNotifier('email');
    await send(email);
    expect(email.sent).toEqual([]);
  });
});

/** The owner of the seller in the inventory. */
const owner = async () => {
  const [seller] = await inventory.db.select().from(sellerAccounts);
  if (seller === undefined) throw new Error('No seller');
  const { id: sellerId, ownerUserId: userId } = seller;
  await inventory.db
    .insert(sellerMembers)
    .values({ sellerId, userId, role: 'owner' })
    .onConflictDoNothing();
  await inventory.db.update(users).set({ email: 'owner@example.com' }).where(eq(users.id, userId));
  return [userId] as const;
};
const sellerOf = async (userId: string) => {
  const isTheirs = eq(sellerAccounts.ownerUserId, userId);
  return (await inventory.db.select().from(sellerAccounts).where(isTheirs))[0]?.id ?? '';
};

describe('news.clean', () => {
  it('deletes what is old, read or not, and what someone was told about items that are gone', async () => {
    const { db, pool } = inventory;
    const { id: userId } = await addPerson();
    const days = (count: number) => minutes(-count * 24 * 60);
    await add(userId, { happenedAt: days(91) });
    await add(userId, { happenedAt: days(91), sendAt: null, readAt: days(91) });
    const kept = await add(userId, { happenedAt: days(89) });

    const [card] = await db.select().from(cards);
    if (card === undefined) throw new Error('No card');
    const [want] = await db
      .insert(wantItems)
      .values({ userId, productKey: 'a', card, copy: 'any' })
      .returning();
    const raw = { grader: null, grade: null };
    const [listed, gone, recent] = [
      await inventory.addItem({ ...raw, visibility: 'live' }),
      await inventory.addItem(raw),
      await inventory.addItem(raw),
    ];
    const wantId = want?.id ?? '';
    await db.insert(wantMatches).values([
      { wantId, itemId: listed, createdAt: days(91) },
      { wantId, itemId: gone, createdAt: days(91) },
      { wantId, itemId: randomUUID(), createdAt: days(91) }, // the seller has deleted it
      { wantId, itemId: recent, createdAt: days(89) },
    ]);
    await cleanNews(pool, signal);
    expect((await db.select().from(notifications)).map(({ id }) => id)).toEqual([kept]);
    const matches = await db.select().from(wantMatches);
    expect(matches.map(({ itemId }) => itemId).toSorted()).toEqual([listed, recent].toSorted());
    expect(await db.$count(items)).toBe(3);
  });

  it('takes people off the waitlist after the time that its page names, from the first time on', async () => {
    const { db, pool } = inventory;
    const joined = (days: number) => ({
      email: `${days}@example.com`,
      sells: true,
      buys: false,
      runsShows: false,
      createdAt: minutes(-days * 24 * 60),
      updatedAt: new Date(), // they have typed it again
    });
    await db.insert(waitlist).values([joined(366), joined(364), joined(0)]);
    await cleanNews(pool, signal);
    const left = await db.select().from(waitlist).orderBy(waitlist.createdAt);
    expect(left.map(({ email }) => email)).toEqual(['364@example.com', '0@example.com']);
  });

  it('takes more than one step, and leaves what someone is changing', async () => {
    const { pool, db } = inventory;
    const { id: userId } = await addPerson();
    await db.execute(sql`
      insert into app.notifications (user_id, kind, group_id, ref_id, happened_at)
      select ${userId}, 'offer_ended', gen_random_uuid(), gen_random_uuid(), now() - interval '100 days'
      from generate_series(1, 11000)`);
    const [busy] = await db.select().from(notifications).limit(1);
    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(notifications)
        .where(eq(notifications.id, busy?.id ?? ''))
        .for('update');
      await cleanNews(pool, signal);
      expect(await db.$count(notifications)).toBe(1);
    });
    await cleanNews(pool, signal);
    expect(await db.$count(notifications)).toBe(0);
  });
});
