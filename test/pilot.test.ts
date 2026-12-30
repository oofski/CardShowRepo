import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

import type { QueueName } from '@app/db';
import { createTestDatabase, sendTestJob, type TestDatabase } from '@app/db/testing';
import {
  type FakeAuth,
  type FakeAuthUser,
  type FakePhone,
  type FakePushService,
  type FakeStorage,
  startFakeAuth,
  startFakePushService,
  startFakeStorage,
} from '@app/providers/testing';
import sharp from 'sharp';
import { afterAll, beforeAll, expect, inject, it, onTestFinished } from 'vitest';

// A whole day at a show without payments: the API and the worker as a host starts them, with the settings of
// production. Only Supabase and the service that brings news to phones are stand-ins. At the end nobody has got an
// error report.

/** Production only takes https addresses, so each process is told where these three lead to. */
const AUTH_URL = 'https://pilot.supabase.example/auth/v1';
const STORAGE_URL = 'https://pilot.supabase.example/storage/v1';
const PUSH_URL = 'https://fcm.googleapis.com/';

let database: TestDatabase;
/** Signs in as app_service, like in production, with a password that only this run knows. */
const login = { name: `pilot_${randomUUID().slice(0, 8)}`, password: randomUUID() };
let auth: FakeAuth;
let storage: FakeStorage;
let push: FakePushService;
let sentry: Server;
/** The type of each error that a process has reported. */
const reports: string[] = [];
let env: Record<string, string>;
let url: string;
const portOf = (server: Server) => (server.address() as AddressInfo).port;

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  await database.query(`create role ${login.name} login password '${login.password}'
    in role app_service; alter role ${login.name} set role = app_service`);
  [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  push = await startFakePushService();
  sentry = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      const isZipped = req.headers['content-encoding'] === 'gzip';
      const text = (isZipped ? gunzipSync(body) : body).toString();
      reports.push(...[...text.matchAll(/"type":"(\w+)","value"/g)].map(([, type = '']) => type));
      res.end('{}');
    });
  }).listen(0, '127.0.0.1');
  const free = createServer().listen(0, '127.0.0.1');
  await Promise.all([once(sentry, 'listening'), once(free, 'listening')]);
  url = `http://127.0.0.1:${portOf(free)}`;
  const address = new URL(database.owner.url);
  address.username = login.name;
  address.password = login.password;
  const redirect = `const { fetch } = globalThis;
    globalThis.fetch = (url, init) => fetch(String(url).replace('${AUTH_URL}', '${auth.url}')
      .replace('${STORAGE_URL}', '${storage.url}').replace('${PUSH_URL}', '${push.url}'), init);`;
  env = {
    PATH: process.env['PATH'] ?? '',
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(redirect)}`,
    APP_ENV: 'production',
    PAYMENTS: 'off',
    DATABASE_URL: address.href,
    SENTRY_DSN: `http://key@127.0.0.1:${portOf(sentry)}/1`,
    AUTH_URL,
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_test',
    STORAGE_URL,
    SUPABASE_SECRET_KEY: 'sb_secret_test',
    CLIENT_ADDRESS: 'forwarded:loopback',
    APP_URL: 'https://app.example.com',
    PUSH_PRIVATE_KEY: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', // from the example of RFC 8291
    API_PORT: String(portOf(free)),
  };
  free.close();
  await once(free, 'close');
});
afterAll(async () => {
  await database.query(`drop role ${login.name}`);
  await database.drop();
  await auth.close();
  await storage.close();
  await push.close();
  sentry.close();
});

/** Starts a script of ours, and gives what it has written, and how to end it as a host does. */
function start(script: string) {
  const child = spawn(process.execPath, [script], { env });
  onTestFinished(() => void child.kill('SIGKILL')); // when the test fails in the middle
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (part: Buffer) => (output += part.toString()));
  }
  const ended = once(child, 'exit') as Promise<[code: number | null]>;
  return {
    output: () => output,
    ended,
    stop: async () => {
      child.kill('SIGTERM');
      return (await ended)[0];
    },
  };
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
const HALL = '203.0.113.7'; // everyone there has one address
async function send(
  who: FakeAuthUser | undefined,
  method: Method,
  path: string,
  body?: object | string,
) {
  const token = who && (await auth.sign({ ...auth.claimsFor(who), iss: AUTH_URL }));
  const type = typeof body === 'string' ? 'text/csv' : 'application/json';
  return fetch(`${url}/v1${path}`, {
    method,
    headers: {
      'x-forwarded-for': HALL,
      ...(token !== undefined && { authorization: `Bearer ${token}` }),
      ...(body !== undefined && { 'content-type': type }),
    },
    body: typeof body === 'object' ? JSON.stringify(body) : (body ?? null),
  });
}
/** For a step that has to work. */
async function must<T = unknown>(...request: Parameters<typeof send>): Promise<T> {
  const answer = await send(...request);
  const text = await answer.text();
  if (!answer.ok) throw new Error(`${request[1]} ${request[2]}: ${answer.status} ${text}`);
  return (text === '' ? undefined : JSON.parse(text)) as T;
}
/** Why something is refused. */
async function refusal(...request: Parameters<typeof send>): Promise<string> {
  const answer = await send(...request);
  const { error } = (await answer.json()) as { error?: { code: string } };
  return `${answer.status} ${error?.code}`;
}

async function signUp(handle: string): Promise<FakeAuthUser & { handle: string }> {
  const person = auth.addUser();
  await must(person, 'POST', '/me', { handle, displayName: handle, confirmedAge: 18 });
  return Object.assign(person, { handle });
}

interface Item {
  id: string;
  ships: boolean;
  visibility: string;
  saleState: string;
  version: number;
  photos: { status: string; links: { large: string } | null }[];
}
interface Id {
  id: string;
}
type News = { notifications: { kind: string }[] };
const kindsFor = async (who: FakeAuthUser) =>
  (await must<News>(who, 'GET', '/notifications')).notifications.map(({ kind }) => kind);

const titlesOn = ({ messages }: FakePhone) =>
  messages.map((message) => (message as { notification: { title: string } }).notification.title);

const TROUT = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2011',
  setName: 'Update',
  cardNumber: 'US175',
  player: 'Mike Trout',
};
/** Everything that the clock starts in a day. */
const EACH_DAY = [
  'system.heartbeat',
  'certs.check',
  'deals.expire',
  'photos.clean',
  'photos.cut',
  'payments.check',
  'sales.advance',
  'provider.check',
  'bids.tell',
  'follows.tell',
  'people.count',
  'news.send',
  'news.clean',
  'reports.find',
] as const satisfies QueueName[];
const openJobs = async () =>
  database.query(
    `select name from pgboss.job where state in ('created', 'retry', 'active', 'failed')`,
  );

it('sellers, buyers and an admin get through a whole day at a show', async () => {
  const prepared = start('apps/worker/scripts/prepare-storage.ts');
  expect([(await prepared.ended)[0], prepared.output()]).toEqual([0, expect.any(String)]);
  const [api, worker] = [start('apps/api/src/main.ts'), start('apps/worker/src/main.ts')];
  await expect.poll(api.output, { timeout: 20_000 }).toContain('api ready');
  await expect.poll(worker.output, { timeout: 20_000 }).toContain('worker ready');
  expect((await fetch(`${url}/ready`)).status).toBe(200);
  expect((await fetch(`${url}/documentation`)).status).toBe(404);
  expect(await must(undefined, 'GET', '/settings')).toMatchObject({
    onlinePayments: false,
    pushKey: expect.stringMatching(/^[\w-]{87}$/) as string,
  });

  // Before the doors open
  const admin = await signUp('morgan');
  await database.query('update app.users set is_admin = true where id = $1', [admin.id]);
  expect(await refusal(admin, 'GET', '/admin/overview')).toBe('403 second_factor_required');
  admin.hasSecondFactor = true;
  const timeZone = 'America/Chicago';
  const today = Temporal.Now.plainDateISO(timeZone);
  const dates = [-1, 0, 1].map((days) => today.add({ days }).toString());
  const { id: showId } = await must<Id>(admin, 'POST', '/shows', {
    name: 'The Card Show',
    venue: 'City Hall',
    city: 'Dallas',
    region: 'TX',
    timeZone,
    days: dates.map((date) => ({ date, opens: '00:00', closes: '23:59' })),
  });
  const [seller, helper, buyer, rival] = [
    await signUp('the_seller'),
    await signUp('the_helper'),
    await signUp('the_buyer'),
    await signUp('the_rival'),
  ];
  await must(seller, 'POST', '/seller');
  const phone = push.addPhone();
  const { p256dh, auth: secret } = phone;
  const endpoint = phone.endpoint.replace(push.url, PUSH_URL);
  await must(seller, 'POST', '/me/devices', { endpoint, p256dh, auth: secret });
  await expect
    .poll(() => titlesOn(phone), { timeout: 20_000 })
    .toEqual(['This phone gets your news now']);
  const table = { dates, tableNumber: '214' };
  const { id: boothId } = await must<Id>(seller, 'POST', `/shows/${showId}/booths`, table);
  await must(buyer, 'POST', '/wants', { card: TROUT, maxPriceCents: 60_000 });
  await must(buyer, 'POST', '/follows', { sellerHandle: seller.handle });
  await must(buyer, 'POST', '/follows', { showId });

  // The seller fills the inventory: one slab by its code, one box, and a list of 60
  const scan = { code: '84512277', grader: 'PSA' };
  expect(await must(seller, 'POST', '/scan/cert', scan)).toMatchObject({ check: 'not_checked' });
  expect(await must(seller, 'POST', '/scan/upc', { code: '053334147002' })).toMatchObject({
    product: null,
  });
  const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' };
  const trout = await must<Item>(seller, 'POST', '/items', {
    card: TROUT,
    slab,
    priceCents: 50_000,
    costCents: 30_000,
  });
  expect(trout.ships).toBe(false);
  const rows = Array.from(
    { length: 60 },
    (_, index) => `Baseball,Topps,1987,Set,${index},Player ${index},5`,
  );
  const list = ['Sport,Brand,Year,Set,Card #,Player,Price', ...rows].join('\n');
  expect(await must(seller, 'POST', '/items/import', list)).toMatchObject({ imported: 60 });
  const { items } = await must<{ items: Item[] }>(seller, 'GET', '/items?limit=100');
  expect(items.filter(({ ships }) => ships)).toEqual([]);

  // A photo goes to Supabase, and the worker makes its pictures
  const file = await sharp({
    create: { width: 600, height: 800, channels: 3, background: '#204060' },
  })
    .jpeg()
    .toBuffer();
  const { photo, upload } = await must<{
    photo: Id;
    upload: { method: string; url: string; headers: Record<string, string> };
  }>(seller, 'POST', `/items/${trout.id}/photos`, {
    kind: 'front',
    contentType: 'image/jpeg',
    bytes: file.length,
  });
  const { method, headers } = upload;
  const open = (link: string) => link.replace(STORAGE_URL, storage.url);
  const sent = await fetch(open(upload.url), { method, headers, body: new Uint8Array(file) });
  expect(sent.status).toBe(200);
  await must(seller, 'POST', `/items/${trout.id}/photos/${photo.id}/uploaded`, {});

  // The free plan has 50 places, and an admin gives a larger one
  const publish = (itemIds: string[]) =>
    must<{ done: string[]; refused: { itemId: string; reason: string }[] }>(
      seller,
      'POST',
      '/items/bulk',
      { itemIds, visibility: 'live' },
    );
  const all = [trout.id, ...items.map(({ id }) => id).filter((id) => id !== trout.id)];
  const first = await publish(all);
  expect(first.done).toHaveLength(50);
  expect(new Set(first.refused.map(({ reason }) => reason))).toEqual(new Set(['plan_limit']));
  await must(admin, 'PATCH', `/admin/sellers/${seller.handle}`, { grantedPlan: 'team' });
  const second = await publish(first.refused.map(({ itemId }) => itemId));
  expect([second.done.length, second.refused]).toEqual([11, []]);
  expect(await must(seller, 'GET', '/subscriptions')).toMatchObject({
    plan: 'team',
    from: 'granted',
  });
  await must(seller, 'POST', '/seller/invites', { email: helper.email });
  const { invites } = await must<{ invites: Id[] }>(helper, 'GET', '/invites');
  await must(helper, 'POST', `/invites/${invites[0]?.id}/accept`);

  // Visitors look around
  await expect.poll(() => kindsFor(buyer), { timeout: 20_000 }).toContain('want_offered');
  const look = <T>(path: string) => must<T>(undefined, 'GET', path);
  type Found = { listings: { id: string; ships: boolean }[] };
  const found = { listings: [{ id: trout.id, ships: false }] };
  expect(await look<Found>('/listings?q=trout+psa+9')).toMatchObject(found);
  expect(await look<Found>(`/listings?q=trout&boothId=${boothId}`)).toMatchObject(found);
  expect(await look('/shows')).toMatchObject({ shows: [{ id: showId, isOn: true }] });
  expect(await look(`/shows/${showId}/booths`)).toMatchObject({
    booths: [{ tableNumber: '214' }],
  });
  const page = await look<{ card: Id; photo: { large: string } | null }>(`/listings/${trout.id}`);
  for (const path of ['market', 'comps']) await look(`/cards/${page.card.id}/${path}`);
  expect(await look('/feed')).toMatchObject({ sales: [] });
  const ready = async () => (await must<Item>(seller, 'GET', `/items/${trout.id}`)).photos[0];
  await expect.poll(ready, { timeout: 30_000 }).toMatchObject({ status: 'ready' });
  const picture = await fetch(open((await ready())?.links?.large ?? ''));
  expect(picture.headers.get('content-type')).toBe('image/webp');

  // At the table: an offer, a counteroffer, a hold, and the card is sold
  const offer = (amountCents: number) => ({ channel: 'booth', amountCents });
  const theirs = await must<Id>(buyer, 'POST', `/items/${trout.id}/offers`, offer(40_000));
  const late = await must<Id>(rival, 'POST', `/items/${trout.id}/offers`, offer(41_000));
  const answer = await must<Id>(helper, 'POST', `/offers/${theirs.id}/counter`, {
    amountCents: 45_000,
  });
  const { thread } = await must<{ thread: Id }>(buyer, 'POST', '/threads', {
    itemId: trout.id,
    body: 'Can you keep it until noon?',
  });
  await must(seller, 'POST', `/threads/${thread.id}/messages`, { body: 'Yes, at table 214' });
  await must(buyer, 'POST', `/offers/${answer.id}/accept`);
  expect(await must(rival, 'GET', `/offers/${late.id}`)).toMatchObject({ status: 'expired' });
  const other = await must<Id>(rival, 'POST', `/items/${all[1]}/offers`, offer(400));
  const { hold } = await must<{ hold: Id | null }>(seller, 'POST', `/offers/${other.id}/accept`);
  await must(rival, 'POST', `/reservations/${hold?.id}/cancel`);
  const sale = { clientId: randomUUID(), priceCents: 45_000, showId, offerId: answer.id };
  await must(helper, 'POST', `/items/${trout.id}/mark-sold`, sale);
  await must(helper, 'POST', `/items/${trout.id}/mark-sold`, sale); // the phone had no answer
  expect(await must(buyer, 'GET', '/sales?as=buyer')).toMatchObject({
    sales: [{ priceCents: 45_000, channel: 'booth', state: 'completed' }],
  });
  expect(await must(seller, 'GET', `/seller/pnl?showId=${showId}`)).toMatchObject({
    sales: { count: 1, revenueCents: 45_000 },
    profitCents: 15_000,
  });

  // Trouble with a person
  const { thread: bad } = await must<{ thread: Id }>(rival, 'POST', '/threads', {
    itemId: all[2],
    body: 'Pay me now',
  });
  const { messages } = await must<{ messages: Id[] }>(seller, 'GET', `/threads/${bad.id}/messages`);
  const report = { messageId: messages[0]?.id, reason: 'scam', note: 'Asks for money' };
  await must(seller, 'POST', '/reports', report);
  await must(seller, 'POST', '/blocks', { threadId: bad.id });
  const { cases } = await must<{ cases: { reportId: string }[] }>(admin, 'GET', '/admin/reports');
  const reportId = cases[0]?.reportId;
  await must(admin, 'GET', `/admin/reports/${reportId}`);
  await must(admin, 'POST', `/admin/reports/${reportId}/decision`, {
    reportIds: [reportId],
    decision: 'warn',
    reason: 'scam',
    note: 'Do not ask for money',
  });

  // Whoever tries what the app hides, and strangers on the internet
  const OFF = '409 payments_off';
  const online = { channel: 'online', amountCents: 400, paymentMethodId: 'pm_1' };
  const wanted = { cardId: page.card.id, slab: { grader: 'PSA', grade: '9' } };
  const bid = { ...wanted, amountCents: 100, isAnonymous: true, paymentMethodId: 'pm_1' };
  expect(await must(buyer, 'GET', '/me/payment-methods')).toEqual({ paymentMethods: [] });
  expect([
    await refusal(buyer, 'POST', '/me/payment-methods'),
    await refusal(buyer, 'POST', `/items/${all[1]}/offers`, online),
    await refusal(buyer, 'POST', '/bids', bid),
    await refusal(seller, 'POST', '/subscriptions', { plan: 'seller' }),
    await refusal(seller, 'POST', '/seller/onboarding'),
    await refusal(seller, 'PATCH', `/items/${all[1]}`, { version: 2, ships: true }),
    await refusal(undefined, 'POST', '/webhooks/stripe', { id: 'evt_1' }),
  ]).toEqual(Array.from({ length: 7 }, () => OFF));

  // The clock goes round once, an hour after the cards were published
  await database.query(`update app.listings set listed_at = listed_at - interval '1 hour';
      update app.follows set told_until = told_until - interval '1 hour'`);
  for (const queue of EACH_DAY) {
    await sendTestJob(database, queue, {}).catch(() => undefined); // the real clock was faster
  }
  await expect.poll(openJobs, { timeout: 40_000 }).toEqual([]);
  const done = await database.query(
    `select distinct name from pgboss.job where state = 'completed'`,
  );
  expect(done.map(({ name }) => name)).toEqual(expect.arrayContaining(EACH_DAY));
  const news = ['message_received', 'offer_countered', 'seller_listed', 'want_offered'];
  expect((await kindsFor(buyer)).toSorted()).toEqual(news);
  expect(titlesOn(phone).length).toBeGreaterThan(1); // the news of the day, in one message or two
  const status = await fetch(`${url}/status`);
  expect(await status.json()).toEqual({ database: 'ok', worker: 'ok', jobs: 'ok' });

  expect([await api.stop(), await worker.stop()]).toEqual([0, 0]);
  const errors = (api.output() + worker.output())
    .split('\n')
    .filter((line) => line.startsWith('{') && (JSON.parse(line) as { level: number }).level >= 50);
  expect(errors).toEqual([]);
  // Only in our image the process for photos can be locked in, and test/check-image.ts tries that.
  expect(reports).toEqual(['PhotoProcessNotLocked']);
});
