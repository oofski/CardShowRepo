import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { createJobSender, notifications, pushDevices, sellerAccounts, users } from '@app/db';
import { createLogger } from '@app/observability';
import {
  createPush,
  createSupabaseStorage,
  type PushAddress,
  type PushNotifier,
} from '@app/providers';
import {
  createFakePayments,
  type FakePhone,
  type FakePushService,
  startFakePushService,
} from '@app/providers/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { cleanNews, sendNews } from '../src/news.ts';
import { type NewsJobDependencies, startWorker } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

const APP_URL = 'https://app.example.com';

let inventory: TestInventory;
let service: FakePushService;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
});
const reportError = vi.fn<NewsJobDependencies['reportError']>();
beforeEach(async () => {
  await inventory.db.delete(notifications);
  await inventory.db.delete(pushDevices);
  reportError.mockReset();
  service = await startFakePushService();
  return () => service.close();
});
afterAll(() => inventory.close());

/** Of a worker of its own. before() runs in front of each request. */
function makePush({
  timeoutMs = 30_000,
  before = () => {},
}: { timeoutMs?: number; before?: (to: PushAddress) => unknown } = {}): PushNotifier {
  const { channel, send } = createPush({
    privateKey: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', // from the example of RFC 8291
    appUrl: APP_URL,
    timeoutMs,
    isAllowed: (endpoint) => endpoint.startsWith('http://127.0.0.1:'),
  });
  return {
    channel,
    send: async (message) => {
      await before(message.to);
      await send(message);
    },
  };
}
const send = (push = makePush(), { signal } = new AbortController()) => {
  // It sends no jobs.
  const jobs = { send: () => Promise.reject(new Error('no')), stop: async () => {} };
  return sendNews({ pool: inventory.pool, jobs, reportError, notifiers: [push] }, signal);
};
const reported = () => reportError.mock.calls.map(([error]) => (error as { code: string }).code);

let people = 0;
async function addPerson(values: Partial<typeof users.$inferInsert> = {}): Promise<string> {
  people += 1;
  const id = randomUUID();
  const person = { id, handle: `push_${people}`, displayName: 'P', ageConfirmed: 18 };
  await inventory.db.insert(users).values({ ...person, ageConfirmedAt: new Date(), ...values });
  return id;
}
async function addPhone(
  userId: string,
  answers?: FakePhone['answers'],
  on = service,
): Promise<FakePhone> {
  const phone = on.addPhone(answers);
  const { endpoint, p256dh, auth } = phone;
  await inventory.db.insert(pushDevices).values({ userId, endpoint, p256dh, auth });
  return phone;
}
const isPhone = ({ endpoint }: Pick<PushAddress, 'endpoint'>) => eq(pushDevices.endpoint, endpoint);
const known = async () =>
  (await inventory.db.select().from(pushDevices)).map(({ endpoint }) => endpoint).toSorted();
async function addNews(userId: string, values: Partial<typeof notifications.$inferInsert> = {}) {
  const id = randomUUID();
  const about = { groupId: randomUUID(), refId: randomUUID(), kind: 'offer_received' } as const;
  await inventory.db
    .insert(notifications)
    .values({ id, userId, ...about, sendAt: new Date(), ...values });
  return id;
}
/** Many people, each with a phone and something new. */
const addCrowd = (count: number, answers: FakePhone['answers'] = []) =>
  Promise.all(
    Array.from({ length: count }, async () => {
      const userId = await addPerson();
      await addNews(userId);
      return addPhone(userId, [...answers]);
    }),
  );
const said = ({ messages }: FakePhone) =>
  messages.map((message) => (message as { notification: { title: string } }).notification.title);
const requestsOf = (phones: FakePhone[]) => phones.flatMap(({ headers }) => headers).length;

describe('news.send to phones', () => {
  it('sends one message to each phone, and nothing twice', async () => {
    const [anna, ben, silent] = [await addPerson(), await addPerson(), await addPerson()];
    const [first, second] = [await addPhone(anna), await addPhone(anna)];
    const other = await addPhone(ben);
    const newsId = await addNews(anna);
    for (const kind of ['offer_received', 'item_cheaper', 'notice'] as const) {
      await addNews(ben, { kind });
    }
    await addNews(silent); // they have no phone here
    await send();
    await send();
    const message = (title: string, path: string) => ({
      web_push: 8030,
      notification: { title, navigate: `${APP_URL}${path}#own`, tag: 'news' },
    });
    expect([first.messages, second.messages, other.messages]).toEqual([
      [message('You have a new offer', `/news?id=${newsId}`)],
      [message('You have a new offer', `/news?id=${newsId}`)],
      [message('There are 3 new things in the app', '/news')],
    ]);
    expect(reported()).toEqual([]);
  });

  it('sends nothing twice when several workers run at once', async () => {
    const phones = await addCrowd(100);
    await Promise.all([send(), send(), send()]);
    expect(phones.map(({ messages }) => messages.length)).toEqual(phones.map(() => 1));
  });

  it('sends ten at a time, also to the phones of one person, and the oldest news first', async () => {
    const phones: FakePhone[] = [];
    for (let minutes = 1; minutes <= 5; minutes += 1) {
      const userId = await addPerson();
      await addNews(userId, { happenedAt: new Date(Date.now() - minutes * 60_000) });
      for (let count = 0; count < 10; count += 1) phones.push(await addPhone(userId));
    }
    const { promise: ten, resolve: goOn } = Promise.withResolvers<void>();
    let [open, most] = [0, 0];
    const order: string[] = [];
    const { channel, send: sendIt } = makePush();
    await send({
      channel,
      async send(message) {
        order.push(message.to.endpoint);
        open += 1;
        most = Math.max(most, open);
        if (open === 10) goOn();
        await ten;
        await sendIt(message).finally(() => (open -= 1));
      },
    });
    expect([most, requestsOf(phones)]).toEqual([10, 50]);
    const ofOldest = phones.slice(-10).map(({ endpoint }) => endpoint);
    expect(order.slice(0, 10).toSorted()).toEqual(ofOldest.toSorted());
  });

  it('forgets a phone that is gone, and keeps one that came back with new keys meanwhile', async () => {
    const anna = await addPerson();
    const [none, gone, refused, good, back] = [
      await addPhone(anna, [404]),
      await addPhone(anna, [410]),
      await addPhone(anna, [403]),
      await addPhone(anna),
      await addPhone(anna, [410]),
    ];
    await addNews(anna);
    // Its owner allows news again at the moment when the service still says that it is gone.
    const before = async (to: PushAddress) => {
      if (to.endpoint !== back.endpoint) return;
      await inventory.db.update(pushDevices).set({ auth: 'new' }).where(isPhone(back));
    };
    await send(makePush({ before }));
    expect(await known()).toEqual([refused, good, back].map((one) => one.endpoint).toSorted());
    expect([none, gone, refused, good, back].map(({ messages }) => messages.length)).toEqual([
      0, 0, 0, 1, 0,
    ]);
    expect(reported()).toEqual(['http_403']);
  });

  it('tries once more when there is no clear answer, and says no more than a code', async () => {
    const anna = await addPerson();
    const phones = [
      await addPhone(anna, [503]),
      await addPhone(anna, [500, 500, 500]),
      await addPhone(anna, ['redirect', 'redirect']),
    ];
    await addNews(anna);
    await send();
    await send();
    expect(phones.map(({ headers }) => headers.length)).toEqual([2, 2, 1]);
    expect(phones.map(({ messages }) => messages.length)).toEqual([1, 0, 0]);
    expect(service.strays).toEqual([]); // nobody went where the redirect leads
    expect(await known()).toHaveLength(3);
    expect(reported().toSorted()).toEqual(['http_307', 'unavailable']);
    for (const [error, context] of reportError.mock.calls) {
      expect(context).toEqual({ queue: 'news.send' });
      const report = `${(error as Error).stack} ${JSON.stringify([error, context])}`;
      const secrets = phones.flatMap(({ endpoint, auth }) => [endpoint, auth]);
      for (const secret of [anna, 'offer', ...secrets]) expect(report).not.toContain(secret);
    }
  });

  it('stops when its time is over, and what it did not get to goes out the next time', async () => {
    const phones = await addCrowd(50);
    const controller = new AbortController();
    let count = 0;
    const before = () => {
      count += 1;
      if (count === 10) controller.abort();
    };
    await send(makePush({ before }), controller);
    expect(requestsOf(phones)).toBeLessThan(20); // those that had begun
    await send();
    expect(phones.map(({ messages }) => messages.length)).toEqual(phones.map(() => 1));
  });
});

describe('a service that fails', () => {
  it('costs nobody their message when it is well again two seconds later', async () => {
    const phones = await addCrowd(50);
    service.failures = 10; // all that are sent at once
    await send();
    expect(phones.map(({ messages }) => messages.length)).toEqual(phones.map(() => 1));
    expect(reported()).toEqual([]);
  });

  it('is left alone until the next run, and whoever was not tried gets their message then', async () => {
    const other = await startFakePushService();
    const phones = await addCrowd(100);
    const ben = await addPerson();
    const [first, second] = [await addPhone(ben), await addPhone(ben, [], other)];
    await addNews(ben);
    const eva = await addPerson();
    const read = await addPhone(eva);
    const newsOfEva = await addNews(eva);
    const news = () => inventory.db.select().from(notifications).orderBy(asc(notifications.id));
    const atFirst = await news();

    service.failures = Infinity;
    // Eva reads it in the app before it is her turn.
    const before = () =>
      inventory.db
        .update(notifications)
        .set({ readAt: new Date(), sendAt: null })
        .where(eq(notifications.id, newsOfEva));
    await send(makePush({ before }));
    expect(reported()).toEqual(['unavailable']); // one for all
    // Ten at once, and two more while the third of them is still waiting for its second try.
    const tried = phones.filter(({ headers }) => headers.length > 0);
    expect(tried.length).toBeLessThanOrEqual(12);
    expect(requestsOf(phones)).toBe(2 * tried.length);
    expect(said(second)).toEqual(['You have a new offer']);
    // It still gets too old at the same time as before, however long the service is away.
    const due = new Map(atFirst.map(({ id, sendAt }) => [id, sendAt]));
    const left = (await news()).filter(({ sendAt }) => sendAt !== null);
    expect(left).toHaveLength(phones.length - tried.length);
    expect(left.map(({ sendAt }) => sendAt)).toEqual(left.map(({ id }) => due.get(id)));

    service.failures = 0;
    await send();
    await send();
    expect(tried.flatMap(({ messages }) => messages)).toEqual([]); // perhaps it had arrived
    const others = phones.filter((phone) => !tried.includes(phone));
    expect(others.map(({ messages }) => messages.length)).toEqual(others.map(() => 1));
    // Ben has got it on his other phone.
    expect([first, second, read].map(({ messages }) => messages.length)).toEqual([0, 1, 0]);
    await other.close();
  });

  it('is not away because the phones of one person never work', async () => {
    const anna = await addPerson();
    const broken: FakePhone[] = [];
    const answers = Array.from({ length: 100 }, () => 503);
    for (let count = 0; count < 10; count += 1) broken.push(await addPhone(anna, [...answers]));
    await addNews(anna); // the oldest, so it is the first
    const phones = await addCrowd(20);
    await send();
    expect(phones.map(({ messages }) => messages.length)).toEqual(phones.map(() => 1));
    expect(requestsOf(broken)).toBe(20);
  });

  it('is not away when it answers others in between', async () => {
    const people: { userId: string; phone: FakePhone }[] = [];
    for (const answers of [[503, 503], [503, 503], [], [503, 503], []]) {
      const userId = await addPerson();
      people.push({ userId, phone: await addPhone(userId, answers) });
    }
    // Each has news once the one before gets a message, so it is one run with one after the other.
    const waiting = people.values();
    const addNext = async () => {
      const { value: next } = waiting.next();
      if (next !== undefined) await addNews(next.userId);
    };
    await addNext();
    const seen = new Set<string>();
    const before = async ({ endpoint }: PushAddress) => {
      if (!seen.has(endpoint)) await addNext();
      seen.add(endpoint);
    };
    await send(makePush({ before }));
    expect(people.map(({ phone }) => phone.messages.length)).toEqual([0, 0, 1, 0, 1]);
  });
});

describe('whose phone it is', () => {
  it('sends nothing to a phone where somebody else has signed in meanwhile', async () => {
    const [anna, ben] = [await addPerson(), await addPerson()];
    const [tablet, phone] = [await addPhone(anna), await addPhone(anna, [503])];
    await addNews(anna);
    // Ben takes it while the first request is under way, and there would be a second one.
    const before = async ({ endpoint }: PushAddress) => {
      if (endpoint !== phone.endpoint) return;
      await inventory.db.update(pushDevices).set({ userId: ben }).where(isPhone(phone));
    };
    await send(makePush({ before }));
    expect([said(tablet).length, said(phone).length, requestsOf([phone])]).toEqual([1, 0, 1]);

    await addNews(anna, { kind: 'message_received' });
    await addNews(ben, { kind: 'sale_paid' });
    await send();
    expect(said(phone)).toEqual(['A purchase is paid']);
  });

  it('sends nothing after a sign-out, to a suspended person, or for a shop they have left', async () => {
    const [out, suspended, left] = [
      await addPerson(),
      await addPerson({ status: 'suspended' }),
      await addPerson(),
    ];
    const phones = [await addPhone(out), await addPhone(suspended), await addPhone(left)];
    await inventory.db.delete(pushDevices).where(eq(pushDevices.userId, out));
    const [seller] = await inventory.db.select().from(sellerAccounts);
    if (seller === undefined) throw new Error('No seller');
    await addNews(out);
    await addNews(suspended);
    await addNews(left, { sellerId: seller.id });
    await send();
    expect(requestsOf(phones)).toBe(0);
  });
});

it('push.hello greets a new phone, unless it is gone or its owner is locked out', async () => {
  const { database, db } = inventory;
  const slow = await addPhone(await addPerson());
  const phone = await addPhone(await addPerson());
  const locked = await addPhone(await addPerson({ status: 'suspended' }));
  const idOf = async (one: FakePhone) =>
    (await db.select().from(pushDevices).where(isPhone(one)))[0]?.id ?? '';
  // The service of the slow one says nothing before the next one has got its message.
  const [begun, goOn] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const before = async ({ endpoint }: PushAddress) => {
    if (endpoint !== slow.endpoint) return;
    begun.resolve();
    await goOn.promise;
  };
  const worker = await startWorker({
    database: database.config,
    logger: createLogger(
      { service: 'worker', level: 'error', rawErrorMessages: false },
      { write: () => {} },
    ),
    reportError,
    graders: [],
    notifiers: [makePush({ before })],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  const jobs = createJobSender(database.config, () => {});
  const greet = (deviceId: string) =>
    db.transaction((tx) => jobs.send(tx, 'push.hello', { deviceId }));
  await greet(await idOf(slow));
  await begun.promise;
  for (const deviceId of [randomUUID(), await idOf(phone), await idOf(locked)]) {
    await greet(deviceId);
  }
  const hello = ['This phone gets your news now'];
  await expect.poll(() => said(phone), { timeout: 60_000 }).toEqual(hello);
  expect(said(slow)).toEqual([]);
  goOn.resolve();
  const states = `select state from pgboss.job where name = 'push.hello'`;
  await expect
    .poll(() => database.query(states), { timeout: 60_000 })
    .toEqual(Array.from({ length: 4 }, () => ({ state: 'completed' })));
  expect([said(phone), said(slow), requestsOf([locked])]).toEqual([hello, hello, 0]);
  expect(reported()).toEqual([]);
  await jobs.stop();
  await worker.stop(5_000);
});

it('news.clean forgets phones where nobody has opened the app for so long', async () => {
  const { db, pool } = inventory;
  const anna = await addPerson();
  const [old, recent] = [await addPhone(anna), await addPhone(anna)];
  const { keepDays } = businessConfig.notifications;
  for (const [phone, days] of [
    [old, keepDays + 1],
    [recent, keepDays - 1],
  ] as const) {
    const updatedAt = new Date(Date.now() - days * 24 * 60 * 60_000);
    await db.update(pushDevices).set({ updatedAt }).where(isPhone(phone));
  }
  await cleanNews(pool, new AbortController().signal);
  expect(await known()).toEqual([recent.endpoint]);
});
