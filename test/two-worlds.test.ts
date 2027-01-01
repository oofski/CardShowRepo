import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import {
  createJobSender,
  createPool,
  type Database,
  itemPhotos,
  items,
  type JobPayloads,
  type QueueName,
  sellerAccounts,
  users,
  webhookEvents,
} from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { photoKeys, uploadKey } from '@app/domain';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { ROUTES } from '../apps/api/test/permission-routes.ts';
import { createScene, prepare, ROLES } from '../apps/api/test/permission-table.ts';
import { asTestWorld, type TestApi } from '../apps/api/test/test-api.ts';
import {
  everythingIn,
  type Pair,
  type Recorder,
  recordQueries,
  startTwoWorlds,
  type TwoWorlds,
} from '../apps/api/test/two-worlds.ts';
import { cleanPhotos } from '../apps/worker/src/photos/process.ts';
import { findReports } from '../apps/worker/src/reports.ts';
import { startTestWorker } from '../apps/worker/src/test-world.ts';

// What the two worlds must not notice of each other, with the API and the worker (D73): R2, R6 and R7.

let two: TwoWorlds;
let queries: Recorder;
let shopId: string;
/** A photo of the real world that waits for the worker. */
let upload: string;
beforeAll(async () => {
  two = await startTwoWorlds(inject('databaseServerUrl'), {
    // Everything that could reach somebody. The test world gets none of it.
    pushKey:
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    teamEmailDomain: 'example.com',
  });
  const { real, world, pair } = two;
  const scene = await createScene(real);
  const realItem = await real.addItem(scene.sellerId, { visibility: 'live', priceCents: 5_000 });
  const shown = await real.addPhoto(realItem); // one that everybody sees
  upload = await real.addPhoto(realItem, { kind: 'back', status: 'processing', rendering: 0 });
  await putFiles(real.photoStorage, shown, 'real');
  await real.photoStorage.upload(uploadKey(upload), bytes('waits'), 'image/webp');
  const [shop] = await world.db
    .select()
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, pair.seller.id));
  shopId = shop?.id ?? '';
  queries = recordQueries();
});
afterEach(() => vi.useRealTimers());
afterAll(async () => {
  queries.stop();
  await two.close();
});

const bytes = (text: string) => new Uint8Array(Buffer.from(text));
async function putFiles(storage: TwoWorlds['real']['photoStorage'], photoId: string, text: string) {
  const { large, thumbnail } = photoKeys(photoId, 1);
  for (const key of [large, thumbnail]) await storage.upload(key, bytes(text), 'image/webp');
}
/** Every file outside of the test world, with what is in it. */
const realFiles = () =>
  [...two.real.storage.files]
    .filter(([key]) => !key.startsWith('testing/'))
    .map(([key, { body }]) => [key, body.toString('base64')]);

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
async function as<T = { id: string }>(
  who: Pair['buyer'],
  method: Method,
  path: string,
  body?: Record<string, unknown>,
): Promise<T> {
  const response = await two.askAs(two.admin, who.id, method, `/v1${path}`, body);
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return (response.body === '' ? undefined : response.json()) as T;
}

/** One word is only on a card of the test world. */
const WORD = 'zwickelbart';
const CARD = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2024',
  setName: 'Chrome',
  player: `Otto ${WORD}`,
};

/** What somebody does who tries everything. */
async function doEverything() {
  const { buyer, seller } = two.pair;
  const [show] = (await as<{ shows: { id: string }[] }>(buyer, 'GET', '/shows')).shows;
  const showId = show?.id ?? '';
  const card = await as(seller, 'POST', '/items', { card: CARD, priceCents: 9_000, ships: false });
  const itemId = card.id;
  // With a photo of its own.
  const photo = await as<{
    photo: { id: string };
    upload: { url: string; headers: Record<string, string> };
  }>(seller, 'POST', `/items/${itemId}/photos`, {
    kind: 'other',
    contentType: 'image/jpeg',
    bytes: 20_000,
  });
  expect(photo.upload.url).toContain('/testing/incoming/');
  const picture = await sharp({
    create: { width: 1_200, height: 1_600, channels: 3, background: '#b0c4de' },
  })
    .jpeg()
    .toBuffer();
  const sent = await fetch(photo.upload.url, {
    method: 'PUT',
    headers: photo.upload.headers,
    body: new Uint8Array(picture),
  });
  expect(sent.status).toBe(200);
  await as(seller, 'POST', `/items/${itemId}/photos/${photo.photo.id}/uploaded`, {});

  await as(buyer, 'POST', '/wants', { card: CARD, maxPriceCents: 50_000 });
  const bulk = { itemIds: [itemId], visibility: 'live' };
  expect(await as(seller, 'POST', '/items/bulk', bulk)).toMatchObject({ done: [itemId] });
  await as(buyer, 'POST', '/follows', { itemId });
  await as(buyer, 'POST', '/follows', { sellerHandle: seller.handle });
  await as(buyer, 'POST', '/threads', { itemId, body: 'Is it still there?' });
  const offer = await as(buyer, 'POST', `/items/${itemId}/offers`, {
    channel: 'booth',
    amountCents: 8_000,
  });
  const counter = await as(seller, 'POST', `/offers/${offer.id}/counter`, { amountCents: 8_500 });
  await as(buyer, 'POST', `/offers/${counter.id}/accept`);
  await as(seller, 'POST', `/items/${itemId}/mark-sold`, {
    clientId: randomUUID(),
    priceCents: 8_500,
    showId,
    offerId: counter.id,
  });
  const other = await as(seller, 'POST', '/items', {
    card: { ...CARD, cardNumber: '2' },
    ships: false,
  });
  await as(seller, 'POST', '/items/bulk', { itemIds: [other.id], visibility: 'live' });
  await as(buyer, 'POST', '/me/collection', { card: { ...CARD, cardNumber: '3' } });
  await as(buyer, 'POST', '/me/collection/show');
  await as(buyer, 'POST', '/reports', { itemId: other.id, reason: 'fake' });
  await as(buyer, 'POST', '/waitlist', { email: 'tester@example.com' });
  await as(buyer, 'POST', '/me/devices', {
    endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
    p256dh: `B${'A'.repeat(86)}`,
    auth: 'A'.repeat(22),
  });
  expect(await as(buyer, 'GET', '/settings')).toMatchObject({
    pushKey: null,
    onlinePayments: false,
    graderChecks: [],
  });
  return { itemId, photoId: photo.photo.id };
}

/** One for each queue that there is, so a new one is missing here. Each is about something of the test world. */
async function allJobs(): Promise<{ [Q in QueueName]: JobPayloads[Q] }> {
  const { world, pair } = two;
  const itemId = await world.addItem(shopId, { visibility: 'live' });
  // Its next step asks Stripe, when there is one.
  const { saleId, buyerId } = await world.addOnlineSale(itemId, { state: 'reserved' });
  await world.db.update(users).set({ providerCustomerId: 'cus_1' }).where(eq(users.id, buyerId));
  const eventId = randomUUID();
  const about = { eventId, type: 'x', about: 'payment', objectRef: 'pi_1' } as const;
  await world.db.insert(webhookEvents).values({ id: eventId, provider: 'stripe', ...about });
  return {
    'system.heartbeat': {},
    'certs.check': {},
    'photos.process': { photoId: randomUUID() },
    'photos.white': { photoId: randomUUID() },
    'photos.remove': { photoIds: [randomUUID()] },
    'photos.clean': {},
    'photos.cut': {},
    'deals.expire': {},
    'payments.step': { saleId },
    'payments.check': {},
    'sales.advance': {},
    'provider.event': { eventId },
    'provider.check': {},
    'sellers.sync': { sellerId: shopId, what: 'plan' },
    'evidence.process': { evidenceId: randomUUID() },
    'users.level': { userId: pair.buyer.id },
    'bids.tell': {},
    'listings.changed': { itemIds: [itemId] },
    'follows.tell': {},
    'people.count': {},
    'news.send': {},
    'push.hello': { deviceId: randomUUID() },
    'news.clean': {},
    'reports.find': {},
  };
}

/** The next time at which the jobs look what waits for a person. By then every upload is old. */
function nextAlarmHour(): Date {
  const time = new Date(Date.now() + 24 * 60 * 60_000);
  time.setUTCHours(14, 5, 0, 0);
  return time;
}

/** Everything that waits in the queues of the test world, done by its own worker. */
async function doAllJobs(reportError: (error: unknown, context: object) => void) {
  const { world, real } = two;
  const waiting = `select name from pgboss.job where state in ('created', 'retry', 'active')`;
  const isIdle = async () => (await world.database.query(waiting)).length === 0;
  vi.useFakeTimers({ toFake: ['Date'], now: nextAlarmHour(), shouldAdvanceTime: true });
  // Most queues ask only every 30 seconds, but each of them does when it starts.
  for (let round = 0; round < 6 && !(await isIdle()); round += 1) {
    const worker = startTestWorker({
      database: asTestWorld(world.database),
      logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: true }),
      reportError,
      storage: createSupabaseStorage({
        url: real.storage.url,
        secretKey: 'sb_secret_test',
        maxBytes: businessConfig.photos.uploadBytes,
      }),
      appUrl: 'https://app.example.com',
    });
    for (let look = 0; look < 16 && !(await isIdle()); look += 1) await setTimeout(500);
    await worker.stop(5_000);
  }
  vi.useRealTimers();
  expect(await world.database.query(waiting)).toEqual([]);
}

it('nobody real notices it: neither the tables nor the files, and no question reaches them', async () => {
  const { real, world } = two;
  const before = { rows: await everythingIn(real), files: realFiles() };
  const outside = vi.spyOn(globalThis, 'fetch');
  const reportError = vi.fn<(error: unknown, context: object) => void>();

  const { itemId, photoId } = await doEverything();
  const jobs = await allJobs();
  const queues = Object.keys(jobs) as QueueName[];
  for (const queue of queues) {
    // Refused when the clock of a worker was faster. Then the same job waits already, and below each of them has to be done.
    await sendTestJob(world.database, queue, jobs[queue]).catch(() => undefined);
  }
  queries.start();
  outside.mockClear();
  await doAllJobs(reportError);
  expect(queries.sentTo(world.database).length).toBeGreaterThan(100);
  expect(queries.sentTo(real.database)).toEqual([]);

  // Every job has run, and none has failed.
  const rows = await world.database.query(
    `select name, bool_and(state = 'completed') as "isDone" from pgboss.job group by name`,
  );
  const done = rows.filter(({ isDone }) => isDone).map(({ name }) => String(name));
  expect(done.filter((name) => name in jobs).toSorted()).toEqual(queues.toSorted());

  // R7: at the hour of the alarms, with a report that waits. Nothing left the test world but for its own files.
  expect(reportError.mock.calls).toEqual([]);
  const asked = outside.mock.calls.map(([url, options]) => ({
    url: typeof url === 'string' ? url : 'another kind of address',
    body: typeof options?.body === 'string' ? options.body : '',
  }));
  outside.mockRestore();
  expect(asked.length).toBeGreaterThan(5);
  // R6: each of them is about a file in the folder of the test world.
  for (const { url, body } of asked) {
    expect(url.startsWith(`${real.storage.url}/object/`)).toBe(true);
    const names = [
      url.slice(real.storage.url.length).replace(/^\/object\/(?:\w+\/)*?photos(?:\/|$)/, ''),
      ...((JSON.parse(body || '{}') as { prefixes?: string[] }).prefixes ?? []),
      (JSON.parse(body || '{}') as { prefix?: string }).prefix ?? '',
    ].filter((name) => name !== '');
    expect(names.filter((name) => !name.startsWith('testing/'))).toEqual([]);
  }
  expect(real.grader.asked).toEqual([]);

  // The photo is made, from a file that is gone now.
  const [photo] = await world.db.select().from(itemPhotos).where(eq(itemPhotos.id, photoId));
  expect(photo).toMatchObject({ itemId, status: 'ready', rendering: 1 });
  const files = [...real.storage.files.keys()].filter((key) => key.includes(photoId));
  expect(files.toSorted()).toEqual([
    `testing/photos/${photoId}/1-large.webp`,
    `testing/photos/${photoId}/1-thumbnail.webp`,
  ]);

  expect({ rows: await everythingIn(real), files: realFiles() }).toEqual(before);
});

it('the same report raises an alarm in the real world, so the test above can fail', async () => {
  const reportError = vi.fn<(error: unknown, context: object) => void>();
  const pool = createPool(two.world.database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  await findReports({ pool, reportError }, nextAlarmHour());
  await pool.end();
  expect(reportError.mock.calls.map(([error]) => (error as Error).name)).toEqual(['AdminAlarm']);
});

it('has no alarm for a person in the API either', async () => {
  const { limits } = businessConfig;
  const few = { ...limits.waitlist, everybody: [{ max: 1, seconds: 3_600 }] };
  const own = await startTwoWorlds(inject('databaseServerUrl'), {
    limits: { ...limits, waitlist: few },
  });
  const { real, admin, pair, askAs, close } = own;
  const join = async (ask: (body: Record<string, unknown>) => ReturnType<typeof askAs>) => {
    const answers = [];
    for (let i = 0; i < 3; i += 1) {
      answers.push((await ask({ email: `${randomUUID()}@example.com` })).statusCode);
    }
    return answers;
  };
  const inTest = await join((body) => askAs(admin, pair.buyer.id, 'POST', '/v1/waitlist', body));
  expect([inTest, real.reportError.mock.calls]).toEqual([[204, 429, 429], []]);
  // And it has used up nothing of the real one, which does report it.
  const inReal = await join((body) => real.call(undefined, 'POST', '/v1/waitlist', body));
  expect(inReal).toEqual([204, 429, 429]);
  expect(real.reportError.mock.calls.map(([error]) => String(error))).toEqual([
    'WaitlistFull: Too many people join the waitlist',
  ]);
  await close();
});

// R6, the cleaning of each of the two.
it('the cleaning of one world leaves the files of the other alone', async () => {
  const { real, world } = two;
  const lost = randomUUID();
  await real.photoStorage.upload(uploadKey(lost), bytes('nobody knows it'), 'image/webp');
  await world.photoStorage.upload(uploadKey(lost), bytes('nor this one'), 'image/webp');
  const inTest = () => [...real.storage.files.keys()].filter((key) => key.startsWith('testing/'));
  const files = { real: realFiles(), test: inTest() };
  vi.useFakeTimers({ toFake: ['Date'], now: nextAlarmHour() });
  const open = (database: typeof real.database) =>
    createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });

  const testPool = open(world.database);
  await cleanPhotos({ pool: testPool, storage: world.photoStorage });
  await testPool.end();
  expect(realFiles()).toEqual(files.real);
  expect(inTest()).toEqual(files.test.filter((key) => key !== `testing/${uploadKey(lost)}`));

  const left = inTest();
  const realPool = open(real.database);
  await cleanPhotos({ pool: realPool, storage: real.photoStorage });
  await realPool.end();
  expect(inTest()).toEqual(left);
  expect(realFiles().map(([key]) => key)).not.toContain(uploadKey(lost));
});

describe('the memory of the process', () => {
  /** The same word with a mistake in it. */
  const mistyped = (word: string) => word.replace('ck', 'kc');
  const REAL_WORD = 'glockenspieler';

  // Two APIs in one process would both remember the same wrong thing. So the tables say what is right.
  it('gives the real world what its own tables have, although the test world was asked first', async () => {
    const own = await startTwoWorlds(inject('databaseServerUrl')); // nobody has asked these two anything yet
    onTestFinished(() => own.close());
    const { real, world, admin, pair, askAs } = own;
    const shops = {
      real: await real.addSeller(await real.addPerson()),
      test: await world.addSeller(await world.addPerson()),
    };
    const add = async (api: TestApi, sellerId: string, word: string) => {
      const cardId = await api.addCard({ player: `Otto ${word}` });
      const itemId = await api.addItem(sellerId, { cardId, visibility: 'live', priceCents: 9_000 });
      return { cardId, itemId };
    };
    const inTest = await add(world, shops.test, WORD);
    const inReal = await add(real, shops.real, REAL_WORD);
    // One photo with the same id in both.
    const id = randomUUID();
    for (const [api, { itemId }] of [[world, inTest] as const, [real, inReal] as const]) {
      await api.addPhoto(itemId, { id });
      await putFiles(api.photoStorage, id, 'a photo');
    }

    interface Found {
      listings: { id: string }[];
      corrections: { typed: string; used: string[] }[];
    }
    const PAGES = {
      sitemap: '/v1/sitemap',
      testWord: `/v1/listings?q=${mistyped(WORD)}`,
      realWord: `/v1/listings?q=${mistyped(REAL_WORD)}`,
    };
    type Ask = (url: string) => ReturnType<TestApi['call']>;
    const askAll = async (ask: Ask, itemId: string) => ({
      sitemap: (await ask(PAGES.sitemap)).json<{ cards: string[]; boxes: string[] }>(),
      testWord: (await ask(PAGES.testWord)).json<Found>(),
      realWord: (await ask(PAGES.realWord)).json<Found>(),
      page: (await ask(`/v1/listings/${itemId}`)).body,
    });
    const there = await askAll((url) => askAs(admin, pair.buyer.id, 'GET', url), inTest.itemId);
    const here = await askAll((url) => real.call(undefined, 'GET', url), inReal.itemId);

    const NOTHING = { listings: [], corrections: [] };
    const corrected = (word: string, itemId: string) => ({
      listings: [{ id: itemId }],
      corrections: [{ typed: mistyped(word), used: [word] }],
    });
    expect(there.sitemap.cards).toContain(inTest.cardId);
    expect(there.sitemap.cards).not.toContain(inReal.cardId);
    expect(there).toMatchObject({
      testWord: corrected(WORD, inTest.itemId),
      realWord: NOTHING,
      page: expect.stringContaining(`/testing/photos/${id}/1-large.webp`) as string,
    });
    // The only thing that is for sale in the real world.
    expect(here.sitemap).toEqual({ cards: [inReal.cardId], boxes: [], collections: [] });
    expect(here).toMatchObject({
      testWord: NOTHING,
      realWord: corrected(REAL_WORD, inReal.itemId),
      page: expect.stringContaining(`/photos/${id}/1-large.webp`) as string,
    });
    expect(here.page).not.toContain('/testing/');
  });
});

it('does not take what a sender of jobs asks by itself for a question of a request', async () => {
  const { real } = two;
  // It reads its list of queues when it starts, and then again each minute.
  const jobs = createJobSender(real.database.config, () => {});
  onTestFinished(() => jobs.stop());
  queries.start();
  await real.db.transaction((tx) => jobs.send(tx, 'system.heartbeat', {}));
  const isThatOne = (text: string) => /^\s*select\s+q\.name,/i.test(text);
  expect(queries.all().some(isThatOne)).toBe(true);
  expect(queries.sentTo(real.database).filter(isThatOne)).toEqual([]);
});

describe('a request of the real world never asks the test world', () => {
  // The one route that makes the shop there.
  const others = Object.entries(ROUTES).filter(([one]) => one !== 'POST /v1/admin/testing');

  it.each(others)('%s', async (operation, route) => {
    const { real, world } = two;
    for (const role of ['admin', 'owner', 'buyer', 'anonymous'] as const) {
      const scene = await createScene(real);
      const caller = await ROLES[role](scene);
      const { method, url, body } = await prepare(scene, operation, route, caller);
      queries.start();
      await real.call(caller, method, url, body);
      expect(queries.sentTo(world.database)).toEqual([]);
    }
  });
});

it('has two databases that share no item', async () => {
  const { real, world } = two;
  const idsIn = async (db: Database) =>
    (await db.select({ id: items.id }).from(items)).map(({ id }) => id);
  const mine = new Set(await idsIn(real.db));
  expect((await idsIn(world.db)).filter((id) => mine.has(id))).toEqual([]);
});
