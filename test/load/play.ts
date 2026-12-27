import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import { createPool } from '@app/db';
import type { TestDatabase } from '@app/db/testing';
import { createFakePayments, type FakeAuth, startFakeAuth } from '@app/providers/testing';
import type { Pool } from 'pg';

import { findMistakes } from './check.ts';
import { createClient, type Sample } from './client.ts';
import type { Server } from './database.ts';
import { createPeople, createRandom } from './people.ts';
import type { Health } from './service.ts';
import { findPort, type Service, startService } from './services.ts';
import { serveStorage, serveStripe } from './stand-ins.ts';
import type { Step } from './targets.ts';

/** Not counted: the first requests make the connections and fill the memory of Postgres. */
const WARM_UP_SECONDS = 5;

export interface Played {
  samples: Sample[];
  /** What never got through. */
  lost: string[];
  seconds: number;
  apis: Health[];
  workers: Health[];
  /** What the database has used of a processor. undefined = others use the same server. */
  databaseCpuMs: number | undefined;
  /** What pg_stat_statements has counted. */
  statements: { calls: number; ms: number; blocks: number; query: string }[];
  /** How long the driver itself kept its requests waiting, in milliseconds. */
  driverLoopP99: number;
  /** What is wrong, however fast it was. */
  mistakes: string[];
}

/**
 * Lets so many people use so many processes, and then looks whether everything is right.
 *
 * @param server when only this test uses it
 */
export async function play(
  database: TestDatabase,
  step: Step,
  logs: string,
  server?: Server,
): Promise<Played> {
  const mistakes: string[] = [];
  const stripe = createFakePayments();
  const auth = await startFakeAuth();
  const [stripeServer, storage] = [await serveStripe(stripe), await serveStorage()];
  const [apis, workers]: [Service[], Service[]] = [[], []];
  const db = createPool(
    { ...database.owner, poolMax: 3 },
    { applicationName: 'load test', onConnectionError: () => {} },
  );

  const ports = await Promise.all(Array.from({ length: step.apis }, () => findPort()));
  const client = createClient(ports, step.networks, rememberTokens(auth));
  const start = (role: 'api' | 'worker', number: number) =>
    startService(
      role,
      { database, authUrl: auth.url, stripeUrl: stripeServer.url, storageUrl: storage.url },
      { port: ports[number] ?? 3000, logFile: `${logs}/${role}-${number}.log` },
    );

  try {
    for (const number of ports.keys()) apis.push(await start('api', number));
    for (let number = 0; number < step.workers; number += 1) {
      workers.push(await start('worker', number));
    }
    const people = await createPeople(db, client, stripe);
    const { rows: clock } = await db.query<{ now: string }>('select now()::text');

    const worked = new Set<string>();
    const open = createDoor(step.actionsPerSecond, people.acts, worked, mistakes);
    await open(WARM_UP_SECONDS);
    client.samples.length = 0;
    for (const service of [...apis, ...workers]) service.begin();
    if (server) await db.query('select pg_stat_statements_reset()');
    const cpuBefore = await server?.readCpuMs();
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();

    /** Jobs of the worker that died. Another one gets them when their time is over. */
    let abandoned: string[] = [];
    const makeTrouble = async () => {
      await sleep(step.seconds * 300);
      await workers.shift()?.end('SIGKILL');
      workers.push(await start('worker', step.workers));
      // Only now, because Postgres still ends what the dead one has asked for.
      const active = await db.query<{ id: string }>(
        `select id from pgboss.job where state = 'active'`,
      );
      abandoned = active.rows.map(({ id }) => id);
      await sleep(step.seconds * 300);
      ports.pop(); // a host sends it nothing new, and then stops it
      const code = await apis.pop()?.end('SIGTERM');
      if (code !== 0) mistakes.push(`An API that was told to stop ended with ${code}`);
    };
    let isOver = false;
    const deliverAll = async () => {
      const events = stripe.takeEvents();
      for (const event of events) await client.deliver(event);
      return events.length;
    };
    const deliveries = (async () => {
      while (!isOver) {
        await deliverAll();
        await sleep(200);
      }
    })();
    const startedAt = performance.now();
    await Promise.all([open(step.seconds), step.hasTrouble && makeTrouble()]);
    const seconds = (performance.now() - startedAt) / 1_000;
    isOver = true;
    await deliveries;

    const samples = [...client.samples];
    const driverLoopP99 = loop.percentile(99) / 1e6;
    const health = await Promise.all([...apis, ...workers].map((service) => service.readHealth()));
    const cpuAfter = await server?.readCpuMs();
    const statements = server ? await readStatements(db) : [];
    const since = clock[0]?.now ?? '';
    const run = { db, database, stripe, deliverAll, people, worked, since, abandoned };
    mistakes.push(...(await findMistakes(run)));
    return {
      samples,
      lost: client.lost,
      seconds,
      apis: health.slice(0, apis.length),
      workers: health.slice(apis.length),
      databaseCpuMs: cpuBefore && cpuAfter && cpuAfter - cpuBefore,
      statements,
      driverLoopP99,
      mistakes,
    };
  } finally {
    await Promise.all([...apis, ...workers].map((service) => service.end('SIGTERM')));
    client.close();
    await db.end();
    stripeServer.close();
    storage.close();
    await auth.close();
  }
}

/** Everybody signs in once. A token counts for an hour. */
function rememberTokens(auth: FakeAuth): (userId: string) => Promise<string> {
  const tokens = new Map<string, Promise<string>>();
  return (id) => {
    const token = tokens.get(id) ?? auth.tokenFor(auth.addUser({ id, email: `${id}@example.com` }));
    tokens.set(id, token);
    return token;
  };
}

/** The ones that took the most time first. */
async function readStatements(db: Pool): Promise<Played['statements']> {
  const { rows } = await db.query<Played['statements'][number]>(
    `select calls::int, total_exec_time as ms, (shared_blks_hit + shared_blks_read)::int as blocks, query
     from pg_stat_statements
     where toplevel and dbid = (select oid from pg_database where datname = current_database())
     order by total_exec_time desc limit 5`,
  );
  return rows;
}

type Acts = Awaited<ReturnType<typeof createPeople>>['acts'];

/**
 * People come whenever they want, and in each run at the same moments. Nobody waits for the one before: when the API is
 * slow, more and more are waiting, as in reality.
 *
 * @param worked gets the name of each action that somebody could do to its end
 */
function createDoor(perSecond: number, acts: Acts, worked: Set<string>, mistakes: string[]) {
  const random = createRandom(42);
  const names = Object.entries(acts).flatMap(([name, [share]]) =>
    Array.from({ length: share }, () => name),
  );
  async function doIt(name: string, due: number): Promise<void> {
    try {
      if (await acts[name]?.[1](due)) worked.add(name);
    } catch (error) {
      mistakes.push(`${name}: ${String(error)}`);
    }
  }
  return async (seconds: number): Promise<void> => {
    const running: Promise<void>[] = [];
    const end = performance.now() + seconds * 1_000;
    for (let due = performance.now(); due < end;) {
      due += (-Math.log(1 - random()) * 1_000) / perSecond;
      const name = names[Math.floor(random() * names.length)] ?? '';
      const early = due - performance.now();
      if (early > 1) await sleep(early);
      running.push(doIt(name, due));
    }
    await Promise.all(running);
  };
}
