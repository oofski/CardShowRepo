import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

import { businessConfig, type Limit } from '@app/config';
import type { QueueName } from '@app/db';
import { sendTestJob, takeBackTestJobs } from '@app/db/testing';
import { Client, DatabaseError } from 'pg';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';

import { findBreakingSql } from '../packages/db/scripts/breaking-sql.ts';
import { waitUntil } from './load/database.ts';
import { RULES } from './load/rules.ts';
import {
  type Answer,
  HALL,
  makeNextVersion,
  newcomers,
  type Person,
  type Phones,
  phonesAt,
  type Service,
  type Site,
  startProxy,
  startSite,
  tokenFor,
} from './site.ts';

// What milestone M7 has to show, with the processes that a host runs, from their settings on. pilot.test.ts goes through
// every step of a day once, and the tests of apps/api look at each rule alone. Here many people come at the same time,
// and something goes wrong.

const { limits, moderation, openOffersPerBuyer, photos, plans } = businessConfig;

const MIGRATE = 'packages/db/scripts/migrate.ts';
/** With the first steps of docs/RUNBOOK.md, "Deploy". */
async function openSite(): Promise<Site> {
  const site = await startSite(inject('databaseServerUrl'));
  const scripts = [MIGRATE, 'apps/worker/scripts/prepare-storage.ts'];
  const done = await Promise.all(scripts.map((script) => site.run(script)));
  if (done.some(({ code }) => code !== 0)) {
    await site.close();
    throw new Error(done.map(({ output }) => output).join('\n'));
  }
  return site;
}
async function openSiteForTest(): Promise<Site> {
  const site = await openSite();
  onTestFinished(site.close);
  return site;
}

interface Id {
  id: string;
}
const times = <T>(count: number, work: (index: number) => Promise<T>): Promise<T[]> =>
  Promise.all(Array.from({ length: count }, (_, index) => work(index)));
const idsOf = (rows: Record<string, unknown>[]) => rows.map(({ id }) => String(id)).toSorted();
const count = async ({ database }: Site, rows: string, values: unknown[] = []): Promise<number> =>
  Number((await database.query(`select count(*) as n ${rows}`, values))[0]?.['n']);

/** What a limit lets through at once. */
const atOnce = (all: Limit[]) => Math.min(...all.map(({ max }) => max));
/** What it lets through in this time: all at once, and as many as it has filled up again. */
const mostIn = (ms: number, all: Limit[]) =>
  Math.min(...all.map(({ max, seconds }) => max + Math.ceil((ms / 1_000 / seconds) * max)));

/** What the host or a monitor sees. */
const look = async ({ url }: Service, path: '/ready' | '/status') => {
  const response = await fetch(url + path);
  return [response.status, await response.json()] as const;
};
/** What a service has written about something that went wrong. */
const errorsOf = (...services: Service[]) =>
  services
    .flatMap((service) => service.log().split('\n'))
    .filter((line) => line.startsWith('{') && (JSON.parse(line) as { level: number }).level >= 50);
/** Only in our image the process for photos can be locked in, and test/check-image.ts tries that. */
const reportsOf = ({ reports }: Site) =>
  reports
    .filter(({ type }) => type !== 'PhotoProcessNotLocked')
    .map(({ type, code }) => `${type} ${code}`);
const findIn = (texts: string[], secrets: string[]) =>
  secrets.filter((secret) => texts.some((text) => text.includes(secret)));
/** The log names who asks too much, in this one place, so that a person can find them. */
const EAGER = /(?<="code":"too_many_requests"),"userId":"[^"]*"/g;
/** Nothing that belongs to somebody is in a log or a report (AGENTS.md, section 2). */
function expectNoSecrets(site: Site, ...services: Service[]): void {
  const logs = services.map(({ log }) => log().replaceAll(EAGER, ''));
  const written = [...logs, ...site.reports.map(({ text }) => text)];
  const secrets = [...site.secrets, 'eyJ', '@example.com']; // each token begins like this
  expect(findIn(written, secrets)).toEqual([]);
}
async function expectAllRules({ database }: Site): Promise<void> {
  const broken: string[] = [];
  for (const [rule, query] of Object.entries(RULES)) {
    if ((await database.query(query)).length > 0) broken.push(rule);
  }
  expect(broken).toEqual([]);
}

/** An offer at the table. */
const offerOf = (amountCents: number) => ({
  clientId: randomUUID(),
  channel: 'booth',
  amountCents,
});
const saleOf = (showId: string, priceCents: number, offerId?: string) => ({
  clientId: randomUUID(),
  priceCents,
  showId,
  ...(offerId !== undefined && { offerId }),
});

it('1. a day in production without payments: everybody is served, the books are right, and nothing private gets out', async () => {
  const site = await openSiteForTest();
  const [api, worker] = await Promise.all([site.start('api'), site.start('worker')]);
  const { must } = phonesAt(site, api); // asks once, and fails when it is refused
  const { signUp, addAdmin, openShow, openShop } = newcomers(site, { must });
  expect(await must(undefined, 'GET', '/settings')).toMatchObject({ onlinePayments: false });
  const admin = await addAdmin('morgan');
  const show = await openShow(admin);
  const visitors = await times(12, (n) => signUp(`visitor_${n}`));
  const card = {
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    cardNumber: '1',
  };
  const wanted = { card: { ...card, player: 'Everybody Wants' } };
  await times(visitors.length, (n) => must(visitors[n], 'POST', '/wants', wanted));
  const COST = 1_237;
  const shops = await times(4, (n) => openShop(`shop_${n}`, show, { cards: 12, costCents: COST }));
  for (const { owner } of shops) {
    const change = { grantedPlan: 'team' }; // nobody can buy one now (Q80)
    await must(admin, 'PATCH', `/admin/sellers/${owner.handle}`, change);
  }

  const WORDS = 'Meet me behind table twelve';
  site.secrets.push(WORDS, 'Name visitor', 'Name shop');
  const priceFor = (n: number) => 4_000 + n;
  const visit = async (visitor: Person, n: number, { owner, itemIds }: (typeof shops)[number]) => {
    const itemId = itemIds[n];
    await must(visitor, 'GET', `/listings?q=player+${n}&showId=${show.id}`);
    await must(visitor, 'GET', `/listings/${itemId}`);
    const words = { itemId, body: WORDS };
    const { thread } = await must<{ thread: Id }>(visitor, 'POST', '/threads', words);
    await must(owner, 'POST', `/threads/${thread.id}/messages`, { body: WORDS });
    const first = await must<Id>(visitor, 'POST', `/items/${itemId}/offers`, offerOf(3_000));
    const terms = { amountCents: priceFor(n) };
    const second = await must<Id>(owner, 'POST', `/offers/${first.id}/counter`, terms);
    await must(visitor, 'POST', `/offers/${second.id}/accept`);
    // The phone of the seller hears nothing for a while and sends the sale again.
    const sale = saleOf(show.id, priceFor(n), second.id);
    const sent = await times(2, () => must<Id>(owner, 'POST', `/items/${itemId}/mark-sold`, sale));
    expect(new Set(sent.map(({ id }) => id)).size).toBe(1);
  };
  const isOf = (shop: number) => (_: unknown, n: number) => n % shops.length === shop;
  const CASH = 2_500;
  const sellForCash = async ({ owner, itemIds }: (typeof shops)[number], shop: number) => {
    const others = itemIds.filter((_, n) => n % shops.length !== shop); // those of no visitor
    for (const itemId of others.slice(0, 3)) {
      await must(owner, 'POST', `/items/${itemId}/mark-sold`, saleOf(show.id, CASH));
    }
  };
  await Promise.all([
    ...shops.flatMap((shop, index) =>
      visitors.map((visitor, n) => (isOf(index)(visitor, n) ? visit(visitor, n, shop) : undefined)),
    ),
    ...shops.map(sellForCash),
  ]);

  // The books of the sellers and of the buyers say the same, and nobody owes us anything.
  for (const [index, { owner }] of shops.entries()) {
    const prices = [CASH, CASH, CASH, ...visitors.map((_, n) => priceFor(n)).filter(isOf(index))];
    const revenueCents = prices.reduce((sum, price) => sum + price);
    expect(await must(owner, 'GET', `/seller/pnl?showId=${show.id}`)).toMatchObject({
      sales: { count: prices.length, revenueCents, feesCents: 0 },
      profitCents: revenueCents - prices.length * COST,
    });
  }
  for (const [n, visitor] of visitors.entries()) {
    const { sales } = await must<{ sales: object[] }>(visitor, 'GET', '/sales?as=buyer');
    const bought = { priceCents: priceFor(n), channel: 'booth', state: 'completed' };
    expect(sales).toEqual([expect.objectContaining(bought)]);
  }
  await expectAllRules(site);
  expect(await count(site, `from app.sales where payment_state <> 'none'`)).toBe(0);
  const tables = ['money_moves', 'subscriptions', 'webhook_events', 'bids'];
  const rows = await Promise.all(tables.map((table) => count(site, `from app.${table}`)));
  expect(rows).toEqual(tables.map(() => 0));

  // What somebody without an account can read
  const read = async (path: string) => JSON.stringify(await must(undefined, 'GET', path));
  const { listings } = await must<{ listings: Id[] }>(undefined, 'GET', '/listings?limit=100');
  const pages = ['/listings?limit=100', '/shows', `/shows/${show.id}/booths`, '/feed'];
  const all = await Promise.all(
    [...pages, ...listings.map(({ id }) => `/listings/${id}`)].map(read),
  );
  expect(all.join()).toContain('Name shop_3');
  const hidden = [...site.secrets.filter((text) => text !== 'Name shop'), 'visitor_', String(COST)];
  expect(findIn(all, hidden)).toEqual([]);

  // One seller still has the card that all of them look for, and the worker tells each of them once.
  const seller = shops[0]?.owner;
  const { id: late } = await must<Id>(seller, 'POST', '/items', wanted);
  await must(seller, 'POST', '/items/bulk', { itemIds: [late], visibility: 'live' });
  const readNews = async (who: Person) => {
    type News = { notifications: { kind: string; count: number }[] };
    const { notifications } = await must<News>(who, 'GET', '/notifications');
    return notifications.filter(({ kind }) => kind === 'want_offered');
  };
  for (const visitor of visitors) {
    const once = [expect.objectContaining({ count: 1 })];
    await expect.poll(() => readNews(visitor), { timeout: 30_000 }).toEqual(once);
  }
  expect([await api.stop(), await worker.stop()]).toEqual([0, 0]);
  expect([errorsOf(api, worker), reportsOf(site)]).toEqual([[], []]);
  expectNoSecrets(site, api, worker);
});

it('2. an attacker in the hall: they are stopped at each limit, and nobody who is signed in notices', async () => {
  const site = await openSiteForTest();
  const api = await site.start('api');
  const { ask, must } = phonesAt(site, api);
  const { signUp, addAdmin, openShow, openShop } = newcomers(site, { must });
  const admin = await addAdmin('morgan');
  const show = await openShow(admin);
  const shops = await times(3, (n) => openShop(`shop_${n}`, show, { cards: 26 }));
  const cards = shops.flatMap(({ itemIds }) => itemIds);
  const visitors = await times(6, (n) => signUp(`visitor_${n}`));
  const attacker = await signUp('the_attacker');

  const startedAt = performance.now();
  let isOver = false;
  /** Without an account, over 100 connections. Half of them write another address in front of the real one. */
  const flood = { passed: 0, refused: 0 };
  const attack = async (n: number) => {
    const path = n % 10 === 0 ? '/listings?q=player' : '/settings';
    const from = n % 2 === 0 ? HALL : `198.51.100.${n}, ${HALL}`;
    while (!isOver) {
      const { status, retryAfter } = await ask(undefined, 'GET', path, undefined, from);
      if (status !== 429) {
        flood.passed += 1;
        continue;
      }
      flood.refused += 1;
      expect(retryAfter).toBeGreaterThan(0);
      await pause(50);
    }
  };
  /** With an account, more than one person may do. Gives how many were not stopped, and how many are saved. */
  const spam = async (kind: 'conversations' | 'offers') => {
    const answers = await times(atOnce(limits.routes[kind]) + 15, (n) =>
      kind === 'offers'
        ? ask(attacker, 'POST', `/items/${cards[n]}/offers`, offerOf(100))
        : ask(attacker, 'POST', '/threads', { itemId: cards[n], body: 'Buy my cards instead' }),
    );
    const howMany = (isIt: (status: number) => boolean) =>
      answers.filter(({ status }) => isIt(status)).length;
    return {
      passed: howMany((status) => status !== 429),
      saved: howMany((status) => status < 300),
    };
  };
  // All others get what they ask for. A sale has to work at the first try, or must() fails. When too many people read at
  // the same moment the API says so and when to ask again (D35), and the app does that three times at most (D40).
  const read = async (who: Person | undefined, path: string, from = HALL) => {
    for (let tries = 1; ; tries += 1) {
      const { status, code, retryAfter } = await ask(who, 'GET', path, undefined, from);
      if (status < 300) return;
      const isInAMoment = status === 503 && retryAfter > 0;
      if (!isInAMoment || tries > 3) throw new Error(`${path}: ${status} ${code}, try ${tries}`);
      await pause(retryAfter * 1_000);
    }
  };
  const sell = async (owner: Person, itemIds: string[]) => {
    for (const itemId of itemIds) {
      await must(owner, 'POST', `/items/${itemId}/mark-sold`, saleOf(show.id, 5_000));
      await read(owner, '/deals?tab=pending');
    }
  };
  const lookAround = async (visitor: Person | undefined, from = HALL) => {
    while (!isOver) {
      await read(visitor, '/listings?q=player+7', from);
      await read(visitor, `/shows/${show.id}/booths`, from);
      await pause(600); // or they reach a limit of their own
    }
  };
  const sellAll = async () => {
    try {
      await Promise.all(shops.map(({ owner, itemIds }) => sell(owner, itemIds.slice(0, 13))));
      await waitUntil('the attacker is refused', async () => flood.refused > 100, 60);
      await Promise.all(shops.map(({ owner, itemIds }) => sell(owner, itemIds.slice(13))));
    } finally {
      isOver = true;
    }
  };
  const [conversations, offers] = await Promise.all([
    spam('conversations'),
    spam('offers'),
    sellAll(),
    times(100, attack),
    ...visitors.map((visitor) => lookAround(visitor)),
    lookAround(undefined, '198.51.100.250'), // a stranger who is not in the hall
  ]);
  const ms = performance.now() - startedAt;

  for (const [passed, limit] of [
    [flood.passed, limits.address],
    [conversations.passed, limits.routes.conversations],
    [offers.passed, limits.routes.offers],
  ] as const) {
    expect(passed).toBeGreaterThanOrEqual(atOnce(limit));
    expect(passed).toBeLessThanOrEqual(mostIn(ms, limit));
  }
  // Nothing is left of what was refused, and of the sales nothing is missing.
  const sent = `from app.messages where sender_id = $1`;
  expect(await count(site, sent, [attacker.id])).toBe(conversations.saved);
  const made = `from app.offers where buyer_id = $1`;
  expect(await count(site, made, [attacker.id])).toBe(offers.saved);
  expect(await count(site, 'from app.sales')).toBe(cards.length);
  await expectAllRules(site);

  // The log says who it is. An admin locks them out, and that counts for their next request (RUNBOOK, "Someone floods
  // us").
  expect(api.log()).toContain(`"code":"too_many_requests","userId":"${attacker.id}"`);
  const change = { status: 'suspended', reason: 'spam', note: 'You have written to everybody' };
  await must(admin, 'PATCH', `/admin/users/${attacker.handle}`, change);
  const last = await ask(attacker, 'GET', '/deals?tab=pending');
  expect([last.status, last.code]).toEqual([403, 'account_suspended']);
  expect(await api.stop()).toBe(0);
  expect([errorsOf(api), reportsOf(site)]).toEqual([[], []]);
  expectNoSecrets(site, api);
});

it('3. a new version, a crash and the way back while 50 people make offers: each offer is there exactly once', async () => {
  // It only adds, as D39 wants it.
  const migration = `alter table app.offers add column label text not null default '';
    create table app.offer_labels (offer_id uuid primary key references app.offers (id), label text);
    create index offers_label_index on app.offers (label);`;
  expect(findBreakingSql(migration)).toBeUndefined();
  const [site, next] = await Promise.all([openSiteForTest(), makeNextVersion(migration)]);
  onTestFinished(next.remove);
  const [first, firstWorker, second] = await Promise.all([
    site.start('api'),
    site.start('worker'),
    site.start('api', next.folder), // next to the old one, before its migration has run
  ]);
  const proxy = await startProxy(first);
  onTestFinished(proxy.close);
  const { ask, must } = phonesAt(site, proxy);
  const { signUp, addAdmin, openShow, openShop } = newcomers(site, { must });
  const show = await openShow(await addAdmin('morgan'));
  const shops = await times(2, (n) => openShop(`shop_${n}`, show, { cards: 40 }));
  const cards = shops.flatMap(({ itemIds }) => itemIds);
  const buyers = await times(50, (n) => signUp(`buyer_${n}`));

  /** What people were told that is saved, what they heard instead, and what was saved a second time. */
  const [told, troubles, doubles]: [string[], string[], string[]] = [[], [], []];
  /** As the app does it: the same request again, until there is an answer. */
  async function send(who: Person, path: string, body: object): Promise<string> {
    for (const end = Date.now() + 60_000; Date.now() < end;) {
      const answer = await ask<Id>(who, 'POST', path, body).catch(() => undefined);
      if (answer !== undefined && answer.status < 300) return answer.body.id;
      const trouble = answer === undefined ? 'no answer' : `${answer.status} ${answer.code}`;
      if (answer !== undefined && answer.status !== 503) throw new Error(`${path}: ${trouble}`);
      troubles.push(trouble);
      await pause(100);
    }
    throw new Error(`${path}: nobody answers`);
  }
  /** Before the new version, next to it, with it, and after the way back. */
  const PARTS = 4;
  let part = 0;
  const made = Array.from({ length: PARTS }, () => 0);
  /** So that nobody reaches the limit of an hour, however long each part takes. */
  const mostInPart = Math.floor(atOnce(limits.routes.offers) / PARTS);
  const buy = async (buyer: Person, index: number) => {
    const open: string[] = [];
    let [now, inPart] = [part, 0];
    for (let n = index; part < PARTS; n += 1) {
      if (now !== part) [now, inPart] = [part, 0];
      if (inPart < mostInPart) {
        const offer = offerOf(1_000);
        const path = `/items/${cards[n % cards.length]}/offers`;
        // For every third one the phone hears nothing for a while, and sends it again.
        const [id = '', again = id] = await times(n % 3 === 0 ? 2 : 1, () =>
          send(buyer, path, offer),
        );
        if (again !== id) doubles.push(again);
        told.push(id);
        open.push(id);
        made[now] = (made[now] ?? 0) + 1;
        inPart += 1;
      }
      const [oldest] = open;
      if (open.length > openOffersPerBuyer / 2) {
        await send(buyer, `/offers/${oldest}/withdraw`, {});
        open.shift();
      }
      await pause(400);
    }
  };
  const enoughIn = (one: number) =>
    waitUntil(`offers in part ${one}`, async () => (made[one] ?? 0) >= buyers.length, 60);

  const deploy = async () => {
    try {
      await enoughIn(0);
      const early = { status: 'not_ready', reason: 'migration' };
      expect(await look(second, '/ready')).toEqual([503, early]);
      const migrated = await site.run(MIGRATE, next.folder);
      expect(migrated).toEqual({ code: 0, output: '' });
      const mayUse = `select has_table_privilege('app_service', 'app.offer_labels', 'insert') as it`;
      expect(await site.database.query(mayUse)).toEqual([{ it: true }]);
      expect(await look(second, '/ready')).toEqual([200, { status: 'ready' }]);
      part = 1;
      await proxy.sendTo(second);
      const [secondWorker] = await Promise.all([site.start('worker', next.folder), enoughIn(1)]);
      part = 2;
      expect(await Promise.all([first.stop(), firstWorker.stop()])).toEqual([0, 0]);
      await enoughIn(2);
      expect(troubles).toEqual([]); // "nobody notices" (RUNBOOK, "Deploy")

      // The new version ends while people wait for it, and the one before starts again on the newer tables.
      await waitUntil('somebody waits', async () => proxy.waiting() > 0);
      await Promise.all([second.kill(), secondWorker.kill()]);
      const [third, thirdWorker] = await Promise.all([site.start('api'), site.start('worker')]);
      expect(await look(third, '/ready')).toEqual([200, { status: 'ready' }]);
      part = 3;
      await proxy.sendTo(third);
      await enoughIn(3);
      return { third, thirdWorker, secondWorker };
    } finally {
      part = PARTS;
    }
  };
  const [{ third, thirdWorker, secondWorker }] = await Promise.all([deploy(), ...buyers.map(buy)]);

  expect(new Set(troubles)).toEqual(new Set(['no answer']));
  expect(idsOf(await site.database.query('select id from app.offers'))).toEqual(told.toSorted());
  expect([new Set(told).size, doubles]).toEqual([told.length, []]);
  const history = `from app.audit_log where action = 'offer.created'`;
  expect(await count(site, history)).toBe(told.length);
  await expectAllRules(site);
  expect(await Promise.all([third.stop(), thirdWorker.stop()])).toEqual([0, 0]);
  const services = [first, second, third, firstWorker, secondWorker, thirdWorker];
  expect([errorsOf(...services), reportsOf(site)]).toEqual([[], []]);
});

/** What the app itself may never do, or whoever has its keys can hide what they did. */
const ERASERS = [
  'delete from app.audit_log',
  'truncate app.audit_log',
  'update app.audit_log set actor_id = null',
  'drop table app.audit_log',
  'alter table app.audit_log rename to nothing',
  'create rule gone as on insert to app.audit_log do instead nothing',
  'drop schema app cascade',
  'update app.users set is_admin = true',
  'set session_replication_role = replica',
  'set role postgres',
];

it('4. somebody has the account of an admin: an alarm, a limit, and no way to erase what they did', async () => {
  const site = await openSiteForTest();
  const [api, worker] = await Promise.all([site.start('api'), site.start('worker')]);
  const { ask, must } = phonesAt(site, api);
  const { signUp, addAdmin, openShow } = newcomers(site, { must });
  const [admin, other] = [await addAdmin('morgan'), await addAdmin('riley')];
  const show = await openShow(other);
  const people = await times(moderation.suspensionsPerHour, (n) => signUp(`person_${n}`));
  const seller = await signUp('the_seller');
  await must(seller, 'POST', '/seller');
  // All of this was yesterday.
  await site.database.query(`update app.audit_log set created_at = created_at - interval '1 day',
    updated_at = updated_at - interval '1 day'`);
  const readHistory = () =>
    site.database.query(`select * from app.audit_log where created_at < now() - interval '1 day'
      order by id`);
  const history = await readHistory();
  expect(history.length).toBeGreaterThan(people.length);

  // The password alone opens nothing, and neither does a phone on which the code was typed too long ago.
  const change = { version: 1, name: 'Another show' };
  const old = await tokenFor(site.auth, admin, moderation.secondFactorHours + 0.01);
  for (const thief of [
    { ...admin, hasSecondFactor: false },
    { ...admin, token: old },
  ]) {
    const refused = await ask(thief, 'GET', '/admin/overview');
    expect([refused.status, refused.code]).toEqual([403, 'second_factor_required']);
    expect((await ask(thief, 'PATCH', `/shows/${show.id}`, change)).status).toBe(404);
  }

  // The phone itself, a moment after its owner has typed the code.
  const thief = { ...admin, token: await tokenFor(site.auth, admin) };
  const words = { status: 'suspended', reason: 'scam', note: 'You have sold fakes' };
  site.secrets.push(words.note, admin.handle, other.handle);
  const suspend = (who: Person) => must(thief, 'PATCH', `/admin/users/${who.handle}`, words);
  const startedAt = performance.now();
  await suspend(other);
  const atOnceReported = ['AdminAlarm admin_suspended'];
  await expect.poll(() => reportsOf(site), { timeout: 20_000 }).toEqual(atOnceReported);
  for (const person of people) await suspend(person);
  let actions = 1 + people.length;
  /** One plan after the other for a seller, until that is refused. */
  let refusal: Answer | undefined;
  while (refusal === undefined) {
    const body = { grantedPlan: actions % 2 === 0 ? 'team' : 'seller' };
    const answer = await ask(thief, 'PATCH', `/admin/sellers/${seller.handle}`, body);
    if (answer.status === 200) actions += 1;
    else refusal = answer;
  }
  expect(refusal.status).toBe(429);
  expect(refusal.retryAfter).toBeGreaterThan(0);
  const { adminActions } = limits.routes;
  expect(actions).toBeGreaterThanOrEqual(atOnce(adminActions));
  expect(actions).toBeLessThanOrEqual(mostIn(performance.now() - startedAt, adminActions));

  // The worker looks once an hour, and here now.
  await sendTestJob(site.database, 'reports.find', {}).catch(() => undefined); // or the clock was faster
  const alarms = [`adminActions.${actions}`, `suspensions.${1 + people.length}`];
  await expect
    .poll(() => reportsOf(site), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(alarms.map((code) => `AdminAlarm ${code}`)));

  // They even have what the API signs in with, and try to clean up behind them.
  const database = new Client({ connectionString: site.login });
  await database.connect();
  onTestFinished(() => database.end());
  const answers: Record<string, unknown> = {};
  for (const sql of ERASERS) {
    answers[sql] = await database.query(sql).then(
      ({ rowCount }) => `did it with ${rowCount} rows`,
      (error: unknown) => (error instanceof DatabaseError ? error.code : String(error)),
    );
  }
  const NOT_ALLOWED = '42501';
  expect(answers).toEqual(Object.fromEntries(ERASERS.map((sql) => [sql, NOT_ALLOWED])));
  expect(await readHistory()).toEqual(history);
  const done = 'from app.audit_log where actor_id = $1 and action = $2';
  const did = (action: string) => count(site, done, [admin.id, action]);
  expect(await did('user.status_changed')).toBe(1 + people.length);
  expect(await did('seller.plan_granted')).toBe(actions - 1 - people.length);

  // Once the sign-in is ended, all of it is over at once, although the token is good for an hour.
  site.auth.removeUser(admin);
  expect((await ask(thief, 'GET', '/admin/overview')).status).toBe(401);
  expect((await ask(thief, 'PATCH', `/shows/${show.id}`, change)).status).toBe(401);
  expect([await api.stop(), await worker.stop()]).toEqual([0, 0]);
  expect(errorsOf(api, worker)).toEqual([]);
  expectNoSecrets(site, api, worker);
});

it('5. the worker is gone: /status says so, selling goes on, and nothing is lost when it comes back', async () => {
  const site = await openSiteForTest();
  const [api, first] = await Promise.all([site.start('api'), site.start('worker')]);
  const { must } = phonesAt(site, api);
  const { signUp, addAdmin, openShow, openShop } = newcomers(site, { must });
  const show = await openShow(await addAdmin('morgan'));
  const { owner, itemIds } = await openShop('the_shop', show, { cards: 6 });
  const [buyer, rival] = [await signUp('the_buyer'), await signUp('the_rival')];
  const OPEN = `from pgboss.job where state in ('created', 'retry', 'active')`;

  const picture = { width: 300, height: 400, channels: 3, background: '#204060' } as const;
  const file = new Uint8Array(await sharp({ create: picture }).jpeg().toBuffer());
  const addPhoto = async (itemId = '') => {
    const about = { kind: 'front', contentType: 'image/jpeg', bytes: file.length };
    const { photo, upload } = await must<{
      photo: Id;
      upload: { url: string; headers: Record<string, string> };
    }>(owner, 'POST', `/items/${itemId}/photos`, about);
    const { headers } = upload;
    const sent = await fetch(site.open(upload.url), { method: 'PUT', headers, body: file });
    expect(sent.status).toBe(200);
    return () => must(owner, 'POST', `/items/${itemId}/photos/${photo.id}/uploaded`, {});
  };
  const heartbeat = () => sendTestJob(site.database, 'system.heartbeat', {});
  const beats = `from pgboss.job where name = 'system.heartbeat' and state = 'completed'`;
  await heartbeat();
  await expect.poll(() => count(site, beats), { timeout: 30_000 }).toBeGreaterThan(0);
  // It dies while it makes the pictures of a photo.
  const finish = await addPhoto(itemIds[0]);
  site.storage.mode = 'silent';
  await finish();
  const busy = `from pgboss.job where name = 'photos.process' and state = 'active'`;
  await expect.poll(() => count(site, busy), { timeout: 30_000 }).toBe(1);
  await first.kill();
  site.storage.mode = 'ok';

  // Five minutes later somebody hears of it, and the API still gets its requests.
  const passTime = `update pgboss.job set completed_on = completed_on - interval '5 minutes'
    where name = 'system.heartbeat'`;
  await site.database.query(passTime);
  const late = { database: 'ok', worker: 'late', jobs: 'ok' };
  expect(await look(api, '/status')).toEqual([503, late]);
  expect(await look(api, '/ready')).toEqual([200, { status: 'ready' }]);

  // The show goes on.
  const card = { sport: 'baseball', brand: 'Topps', year: '1989', setName: 'New', cardNumber: '1' };
  const added = { card: { ...card, player: 'Somebody' } };
  await must(buyer, 'POST', '/wants', added);
  const { id: newItem } = await must<Id>(owner, 'POST', '/items', added);
  await must(owner, 'POST', '/items/bulk', { itemIds: [newItem], visibility: 'live' });
  const finishNew = await addPhoto(newItem);
  await finishNew();
  await must(buyer, 'POST', '/threads', { itemId: itemIds[1], body: 'Is this still there?' });
  const offer = async (who: Person, itemId = '') =>
    (await must<Id>(who, 'POST', `/items/${itemId}/offers`, offerOf(2_000))).id;
  const sell = async (itemId = '', offerId?: string) => {
    if (offerId !== undefined) await must(owner, 'POST', `/offers/${offerId}/accept`);
    await must(owner, 'POST', `/items/${itemId}/mark-sold`, saleOf(show.id, 2_000, offerId));
  };
  await sell(itemIds[1]);
  await sell(itemIds[2], await offer(buyer, itemIds[2]));
  // The time of an offer and of a held card is over without any worker, and somebody else can have the card.
  const [held, forgotten] = [await offer(buyer, itemIds[3]), await offer(buyer, itemIds[4])];
  await must(owner, 'POST', `/offers/${held}/accept`);
  await site.database.query(`update app.offers set expires_at = now() where status = 'open';
    update app.reservations set expires_at = now() where released_at is null`);
  expect(await must(buyer, 'GET', `/offers/${forgotten}`)).toMatchObject({ status: 'expired' });
  const page = await must(rival, 'GET', `/listings/${itemIds[3]}`);
  expect(page).toMatchObject({ isOnHold: false });
  await sell(itemIds[3], await offer(rival, itemIds[3]));

  const left = await site.database.query(`select id, name, state ${OPEN}`);
  expect(left).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'photos.process', state: 'active' }),
      expect.objectContaining({ name: 'photos.process', state: 'created' }),
      expect.objectContaining({ name: 'listings.changed', state: 'created' }),
    ]),
  );
  // What the dead one had begun is free after some minutes. Each worker looks for that once a minute.
  await site.database.query(`update pgboss.job set started_on = started_on - interval '20 minutes'
    where state = 'active'`);
  const begun = left.filter(({ state }) => state === 'active');
  for (const queue of new Set(begun.map(({ name }) => name as QueueName))) {
    await takeBackTestJobs(site.database, queue);
  }
  await site.database.query(`update pgboss.job set start_after = now() where state = 'retry'`);
  const [again, otherApi] = await Promise.all([site.start('worker'), site.start('api')]);
  await heartbeat();
  await expect.poll(() => count(site, OPEN), { timeout: 60_000 }).toBe(0);
  const done = `from pgboss.job where state = 'completed' and id::text = any($1)`;
  expect(await count(site, done, [idsOf(left)])).toBe(left.length);
  for (const itemId of [itemIds[0], newItem]) {
    const item = await must<{ photos: object[] }>(owner, 'GET', `/items/${itemId}`);
    expect(item.photos).toEqual([expect.objectContaining({ status: 'ready', problem: null })]);
  }
  const news = `select kind, count from app.notifications where user_id = $1 and kind = 'want_offered'`;
  const once = [{ kind: 'want_offered', count: 1 }];
  expect(await site.database.query(news, [buyer.id])).toEqual(once);
  await expectAllRules(site);
  // Asked at another API, because each keeps its answer for a moment.
  const allWell = { database: 'ok', worker: 'ok', jobs: 'ok' };
  expect(await look(otherApi, '/status')).toEqual([200, allWell]);
  const services = [api, otherApi, again];
  expect(await Promise.all(services.map((service) => service.stop()))).toEqual([0, 0, 0]);
  expect([errorsOf(first, ...services), reportsOf(site)]).toEqual([[], []]);
});

describe('6. two APIs at the same time', () => {
  let site: Site;
  let apis: Service[];
  let phones: Phones[];
  let people: ReturnType<typeof newcomers>;
  let show: { id: string; dates: string[] };
  beforeAll(async () => {
    site = await openSite();
    apis = await Promise.all([site.start('api'), site.start('api')]);
    phones = apis.map((api) => phonesAt(site, api));
    people = newcomers(site, at(0));
    show = await people.openShow(await people.addAdmin('morgan'));
  });
  afterAll(() => site.close());

  /** Every second request comes to the other API. */
  const at = (n: number): Phones => {
    const found = phones[n % 2];
    if (found === undefined) throw new Error('There are two');
    return found;
  };
  const codesOf = (answers: Answer[]) => {
    const all = Map.groupBy(answers, ({ status, code }) => code ?? String(status));
    return Object.fromEntries([...all].map(([code, { length }]) => [code, length]));
  };

  it('sell each card once', async () => {
    const { owner, itemIds } = await people.openShop('the_shop', show, { cards: 6 });
    const buyers = await times(8, (n) => people.signUp(`buyer_${n}`));
    const sold = await times(itemIds.length, async (card) => {
      const path = `/items/${itemIds[card]}`;
      const offers = await times(buyers.length, (n) =>
        at(n).must<Id>(buyers[n], 'POST', `${path}/offers`, offerOf(1_000)),
      );
      // Several people work at the table, and each of them accepts another offer.
      const accepted = await times(offers.length, (n) =>
        at(n).ask(owner, 'POST', `/offers/${offers[n]?.id}/accept`),
      );
      expect(codesOf(accepted)).toEqual({ 200: 1, offer_closed: buyers.length - 1 });
      const sales = await times(6, (n) =>
        at(n).ask<Id>(owner, 'POST', `${path}/mark-sold`, saleOf(show.id, 1_000 + n)),
      );
      expect(codesOf(sales)).toEqual({ 201: 1, already_sold: 5 });
      return { id: sales.find(({ status }) => status === 201)?.body.id };
    });
    expect(idsOf(await site.database.query('select id from app.sales'))).toEqual(idsOf(sold));
    await expectAllRules(site);
  });

  it('let nobody publish or upload more than they may', async () => {
    const [most, more] = [plans.free.publishedItemLimit ?? 0, 10];
    const owner = await people.signUp('the_keen_seller');
    await at(0).must(owner, 'POST', '/seller');
    const rows = Array.from({ length: most + more }, (_, n) => `Golf,Topps,2001,Golf,Player ${n}`);
    const list = ['Sport,Brand,Year,Set,Player', ...rows].join('\n');
    await at(0).must(owner, 'POST', '/items/import', list);
    const { items } = await at(0).must<{ items: Id[] }>(owner, 'GET', '/items?limit=100');
    const answers = await times(items.length, (n) =>
      at(n).must<{ done: string[] }>(owner, 'POST', '/items/bulk', {
        itemIds: [items[n]?.id],
        visibility: 'live',
      }),
    );
    expect(answers.flatMap(({ done }) => done)).toHaveLength(most);

    const about = { kind: 'other', contentType: 'image/jpeg', bytes: 1_000 };
    const add = (n: number) =>
      at(n).ask(owner, 'POST', `/items/${items[n % items.length]?.id}/photos`, about);
    const early = photos.openPerSeller - more;
    expect(codesOf(await times(early, add))).toEqual({ 201: early });
    const last = await times(3 * more, (n) => add(early + n)); // for the last places all at once
    expect(codesOf(last)).toEqual({ 201: more, too_many_uploads: 2 * more });
  });

  it('let nobody have more open offers than they may', async () => {
    const [most, more] = [openOffersPerBuyer, 15];
    const early = most - 2;
    const { itemIds } = await people.openShop('another_shop', show, { cards: most + more });
    const found = await times(5, async (who) => {
      const buyer = await people.signUp(`keen_buyer_${who}`);
      const offer = (n: number) => {
        const itemId = itemIds[(n + who * 8) % itemIds.length]; // so that they do not wait for each other
        return at(n).ask(buyer, 'POST', `/items/${itemId}/offers`, offerOf(1_000));
      };
      const first = codesOf(await times(early, offer));
      const last = await times(2 + more, (n) => offer(early + n)); // for the last two places all at once
      return [first, codesOf(last)];
    });
    const asItMay = [{ 201: early }, { 201: 2, too_many_offers: more }];
    expect(found).toEqual(found.map(() => asItMay));
  });

  it('end without an error', async () => {
    expect(await Promise.all(apis.map((api) => api.stop()))).toEqual([0, 0]);
    expect([errorsOf(...apis), reportsOf(site)]).toEqual([[], []]);
  });
});
