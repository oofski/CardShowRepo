import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Agent, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import { items } from '@app/db';
import { eq, sql } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
} from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

/** As many connections to the database as in production. */
const CONNECTIONS = 10;
const HALL = '203.0.113.7';
const SEARCHES = sql`select pg_advisory_xact_lock(1)`;
/** Holds up a sale as well, so it is for tests in which nobody sells anything. */
const LISTINGS_AND_CARDS = sql`lock table app.listings, app.cards in access exclusive mode`;

let api: TestApi;
let port: number;
let owner: Person;
let sellerId: string;
const agent = new Agent({ keepAlive: true, maxSockets: 500 });
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), {
    connections: CONNECTIONS,
    limits: businessConfig.limits,
    clientAddress: { from: 'forwarded', trusted: ['loopback'] },
  });
  await api.app.listen({ host: '127.0.0.1', port: 0 });
  ({ port } = api.app.server.address() as AddressInfo);
  owner = await api.addPerson();
  sellerId = await api.addSeller(owner);
  await Promise.all(
    Array.from({ length: 20 }, () => api.addItem(sellerId, { visibility: 'live' })),
  );
  // Each listing that a search looks at takes 2 ms, as if there were many more of them, and longer while a test
  // holds SEARCHES.
  await api.asOwner.execute(sql`
    create function app.slowly() returns boolean language plpgsql as $$ begin
      perform pg_advisory_xact_lock_shared(1);
      perform pg_sleep(0.002);
      return true;
    end $$;
    create policy searches on app.listings for select using (app.slowly());
    create policy added on app.listings for insert with check (true);
    create policy changed on app.listings for update using (true);
    create policy removed on app.listings for delete using (true);
    alter table app.listings enable row level security`);
});
afterAll(async () => {
  agent.destroy();
  await api.close();
});
afterEach(() => api.reportError.mockClear());

interface Asked {
  who?: Person;
  from?: string;
  method?: 'GET' | 'POST';
  body?: object | string;
  signal?: AbortSignal;
}
interface Answer {
  status: number;
  ms: number;
  retryAfter: string | undefined;
}
/** A request over a real connection. */
async function ask(path: string, options: Asked = {}): Promise<Answer> {
  const { who, from = '198.51.100.1', method = 'GET', body, signal } = options;
  const token = who && (await api.auth.tokenFor(who));
  const startedAt = performance.now();
  const outgoing = request({
    host: '127.0.0.1',
    port,
    path,
    method,
    agent,
    headers: {
      'x-forwarded-for': from,
      ...(token && { authorization: `Bearer ${token}` }),
      ...(body && { 'content-type': typeof body === 'string' ? 'text/csv' : 'application/json' }),
    },
    ...(signal && { signal }),
  });
  outgoing.end(typeof body === 'string' ? body : body && JSON.stringify(body));
  const [incoming] = (await once(outgoing, 'response')) as [
    NodeJS.ReadableStream & Answer & { statusCode: number; headers: Record<string, string> },
  ];
  incoming.resume();
  await once(incoming, 'end');
  return {
    status: incoming.statusCode,
    ms: performance.now() - startedAt,
    retryAfter: incoming.headers['retry-after'],
  };
}
const statusesOf = (answers: Answer[]) => [...new Set(answers.map(({ status }) => status))];
const markSold = (itemId: string, who = owner) =>
  ask(`/v1/items/${itemId}/mark-sold`, {
    who,
    method: 'POST',
    body: { clientId: randomUUID(), priceCents: 500, showId: null },
  });

/** Does something at the database and keeps its locks until the test lets go. */
async function hold(statement: ReturnType<typeof sql>): Promise<() => Promise<void>> {
  const [held, end] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const done = api.asOwner.transaction(async (tx) => {
    await tx.execute(statement);
    held.resolve();
    await end.promise;
  });
  await Promise.race([held.promise, done]);
  const letGo = () => {
    end.resolve();
    return done;
  };
  onTestFinished(letGo); // also when it has failed
  return letGo;
}
const waiting = async () => {
  const [row] = await api.database.query(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return Number(row?.['n']);
};

describe('searches that take long', () => {
  it('leave room for a seller at the table', async () => {
    const itemId = await api.addItem(sellerId);
    const letGo = await hold(SEARCHES);
    // 15 people somewhere, each with a search of their own.
    const searches = Array.from({ length: 15 }, (_, n) =>
      ask('/v1/listings?q=jordan', { from: `198.51.100.${n}` }),
    );
    await expect.poll(waiting).toBe(businessConfig.limits.searchesAtOnce.places);
    const [me, sold] = [await ask('/v1/me', { who: owner }), await markSold(itemId)];
    expect([me.status, sold.status]).toEqual([200, 201]);
    expect(Math.max(me.ms, sold.ms)).toBeLessThan(1_000);
    await letGo();
    expect(statusesOf(await Promise.all(searches))).toEqual([200]);
  });

  it('end with a 503 for whoever has waited too long, and nobody hears of it', async () => {
    const letGo = await hold(SEARCHES);
    const asked = Array.from({ length: 24 }, () => ask('/v1/listings?q=jordan', { who: owner }));
    // Two of them run, 20 wait, and the others would have to wait too long.
    const refused = await Promise.race(asked);
    expect(refused).toMatchObject({ status: 503, retryAfter: '2' });
    expect(refused.ms).toBeLessThan(1_000);
    await sleep(3_100); // as long as anybody waits
    await letGo();
    const statuses = (await Promise.all(asked)).map(({ status }) => status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(2);
    expect(statuses.filter((status) => status === 503)).toHaveLength(22);
    expect(api.reportError).not.toHaveBeenCalled();
  });

  it('have their places together, whether somebody looks for listings or for cards', async () => {
    const letGo = await hold(LISTINGS_AND_CARDS);
    const searches = Array.from({ length: 12 }, (_, n) =>
      ask(`/v1/${n % 2 === 0 ? 'listings' : 'cards'}?q=ohtani`, { from: `198.51.100.${n}` }),
    );
    const { places } = businessConfig.limits.searchesAtOnce;
    await expect.poll(waiting).toBe(places);
    await sleep(300);
    expect(await waiting()).toBe(places);
    await letGo();
    expect(statusesOf(await Promise.all(searches))).toEqual([200]);
  });

  it.each(['listings', 'cards'])(
    'for %s do not stand in the way of the next one when somebody goes on typing',
    async (what) => {
      const letGo = await hold(LISTINGS_AND_CARDS);
      const person = await api.addPerson();
      const typing = new AbortController();
      const first = Array.from({ length: 22 }, () =>
        ask(`/v1/${what}?q=jord`, { who: person, signal: typing.signal }).catch(() => undefined),
      );
      await expect.poll(waiting).toBe(businessConfig.limits.searchesAtOnce.placesEach);
      await sleep(100);
      expect((await ask(`/v1/${what}?q=jorda`, { who: person })).status).toBe(503);
      typing.abort();
      await Promise.all(first);
      await sleep(100);
      const last = ask(`/v1/${what}?q=jordan`, { who: person });
      await sleep(100);
      await letGo();
      expect((await last).status).toBe(200);
    },
  );

  it('of one attacker in the hall slow down nobody else', async () => {
    const person = await api.addPerson();
    let isOver = false;
    const attack = Array.from({ length: 100 }, async () => {
      const seen: number[] = [];
      while (!isOver) {
        const { status } = await ask('/v1/listings?q=ohtani', { from: HALL });
        seen.push(status);
        if (status !== 200) await sleep(20);
      }
      return seen;
    });
    await sleep(200);
    const other = async (options: Asked) => {
      const answers = [];
      while (!isOver) {
        answers.push(await ask('/v1/listings?q=ohtani', options));
        await sleep(50);
      }
      return answers;
    };
    const [signedIn, elsewhere] = [
      other({ who: person, from: HALL }),
      other({ from: '198.51.100.99' }),
    ];
    await sleep(4_000);
    isOver = true;
    const refused = (await Promise.all(attack)).flat().filter((status) => status !== 200);
    expect(refused.length).toBeGreaterThan(100);
    for (const answers of [await signedIn, await elsewhere]) {
      expect(answers.length).toBeGreaterThan(5);
      expect(statusesOf(answers)).toEqual([200]);
    }
    expect(api.reportError).not.toHaveBeenCalled();
  });
});

describe('ten people who sell the same card', () => {
  it('hold up nobody for long, and learn that they can try again', async () => {
    const [wanted, other] = [await api.addItem(sellerId), await api.addItem(sellerId)];
    const letGo = await hold(sql`select from app.items where id = ${wanted} for update`);
    const ten = Array.from({ length: CONNECTIONS }, () => markSold(wanted));
    await expect.poll(waiting).toBe(CONNECTIONS); // every connection there is
    const others = [ask('/v1/me', { who: owner }), ask('/v1/listings'), markSold(other)];
    const answers = await Promise.all(others);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 201]);
    expect(Math.max(...answers.map(({ ms }) => ms))).toBeLessThan(5_000);
    const refused = await Promise.all(ten);
    expect(statusesOf(refused)).toEqual([503]);
    expect(new Set(refused.map(({ retryAfter }) => retryAfter))).toEqual(new Set(['5']));
    await letGo();
    // Nothing was done, so the same request works now.
    const [item] = await api.db.select().from(items).where(eq(items.id, wanted));
    expect(item?.saleState).toBe('available');
    expect((await markSold(wanted)).status).toBe(201);
  });
});

describe('when more than 100 wait for the database', () => {
  it('refuses whoever only reads, and nobody who writes', async () => {
    const wanted = await api.addItem(sellerId);
    const letGo = await hold(sql`select from app.items where id = ${wanted} for update`);
    const ten = Array.from({ length: CONNECTIONS }, () => markSold(wanted));
    await expect.poll(waiting).toBe(CONNECTIONS); // every connection there is
    const card = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf' };
    const write = (n: number) =>
      ask('/v1/items', {
        who: owner,
        method: 'POST',
        body: { card: { ...card, player: `Player ${n}`, cardNumber: String(n) } },
      });
    const writes = Array.from({ length: 20 }, (_, n) => write(n));
    await sleep(200);
    const reads = Array.from({ length: 150 }, () => ask('/v1/me', { who: owner }));
    let answered = 0;
    const counted = Promise.all(reads.map(async (read) => (await read, (answered += 1))));
    await expect.poll(() => answered).toBe(70); // 20 writes and 80 reads wait
    writes.push(write(20), write(21));
    await sleep(200);
    await letGo();
    expect(statusesOf(await Promise.all(writes))).toEqual([201]);
    await counted;
    const refused = (await Promise.all(reads)).filter(({ status }) => status !== 200);
    expect(refused).toHaveLength(70);
    for (const { status, retryAfter } of refused) expect([status, retryAfter]).toEqual([503, '2']);
    const sold = (await Promise.all(ten)).filter(({ status }) => status === 201);
    expect(sold).toHaveLength(1);
    expect(api.reportError).not.toHaveBeenCalled();
  });
});

describe('imports', () => {
  it('run one after the other, and nobody has more than three on their way', async () => {
    const [other, admin] = [await api.addPerson(), await api.addPerson({}, { isAdmin: true })];
    const otherId = await api.addSeller(other);
    const card = 'Sport,Brand,Year,Set,Player\nGolf,Upper Deck,2001';
    const send = (who: Person, n: number, path = '/v1/items/import') =>
      ask(path, { who, method: 'POST', body: `${card},Golf,Player ${n}` });
    const letGo = await hold(
      sql`select from app.seller_accounts where id in (${sellerId}, ${otherId}) for update`,
    );
    const first = send(owner, 1);
    await expect.poll(waiting).toBe(1);
    const waits = [send(owner, 2), send(owner, 3)];
    await sleep(100);
    const others = send(other, 4);
    const checklist = send(admin, 6, '/v1/admin/cards/import?source=list'); // no lock would stop it
    expect(await send(owner, 5)).toMatchObject({ status: 503, retryAfter: '2' });
    expect(await Promise.race([checklist, sleep(500, 'it has to wait')])).toBe('it has to wait');
    expect(await waiting()).toBe(1); // the one of the other seller has not begun
    await letGo();
    expect(statusesOf(await Promise.all([first, ...waits, others, checklist]))).toEqual([200]);
  });
});
