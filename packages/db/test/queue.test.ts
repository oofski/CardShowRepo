import { connect, createServer, type AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';

import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import {
  createJobSender,
  createPool,
  type JobSender,
  startQueueWorker,
  withTransaction,
} from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

const IGNORE = { onQueueError: () => {}, onQueueWarning: () => {}, onJobError: () => {} };

let database: TestDatabase;
let pool: Pool;
let jobs: JobSender;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
  jobs = createJobSender(database.config, () => {});
});
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await database.drop();
});

const sent = () => database.query(`select data from pgboss.job where name = 'photos.process'`);

it('sends a job with the data of a transaction, or not at all', async () => {
  const failing = withTransaction(pool, async (tx) => {
    await jobs.send(tx, 'photos.process', { photoId: 'a' });
    throw new Error('changed my mind');
  });
  await expect(failing).rejects.toThrow('changed my mind');
  expect(await sent()).toEqual([]);
  await withTransaction(pool, async (tx) => {
    await jobs.send(tx, 'photos.process', { photoId: 'b' });
    expect(await sent()).toEqual([]); // nobody can start it before the data is there
  });
  expect(await sent()).toEqual([{ data: { photoId: 'b' } }]);
});

it('gives out the job with the highest priority first, and the oldest of two that are equal', async () => {
  const order = [
    ['first', undefined],
    ['late', -3],
    ['urgent', 5],
    ['second', 0],
  ] as const;
  for (const [data, priority] of order) {
    const options = priority === undefined ? {} : { priority };
    await withTransaction(pool, (tx) =>
      jobs.send(tx, 'sellers.sync', { sellerId: data, what: 'plan' }, options),
    );
  }
  const done: string[] = [];
  const worker = await startQueueWorker(database.config, IGNORE);
  await worker.handle('sellers.sync', async ({ sellerId }) => void done.push(sellerId));
  await expect.poll(() => done, { timeout: 8_000 }).toEqual(['urgent', 'first', 'second', 'late']);
  await worker.stop(1_000);
});

it('starts a new job at once, and hardly asks for one while there is none', async () => {
  // Supabase counts what its pooler sends to the worker.
  const { hostname, port, href } = new URL(database.config.url);
  let answers = 0;
  const between = createServer((client) => {
    const server = connect(Number(port), hostname);
    server.on('data', () => (answers += 1));
    client.pipe(server).pipe(client);
    for (const socket of [client, server]) socket.on('error', () => client.destroy());
  });
  await new Promise<void>((done) => between.listen(0, '127.0.0.1', done));
  const url = href.replace(`:${port}/`, `:${(between.address() as AddressInfo).port}/`);
  const worker = await startQueueWorker({ ...database.config, url }, IGNORE);
  let startedAt = 0;
  await worker.handle('push.hello', async () => void (startedAt = performance.now()), 10);
  await setTimeout(1_500); // its first look at the queue
  answers = 0;
  await setTimeout(6_000);
  expect(answers).toBeLessThan(10); // every two seconds it would be 30
  await withTransaction(pool, (tx) => jobs.send(tx, 'push.hello', { deviceId: '1' }));
  const sentAt = performance.now();
  await expect.poll(() => startedAt, { timeout: 8_000 }).toBeGreaterThan(0);
  expect(startedAt - sentAt).toBeLessThan(1_000);
  await worker.stop(1_000);
  between.close();
});

it('never takes more than three connections to run jobs', async () => {
  const worker = await startQueueWorker({ ...database.config, poolMax: 20 }, IGNORE);
  const queues = ['users.level', 'photos.remove', 'listings.changed', 'provider.event'] as const;
  let done = 0;
  for (const queue of queues) await worker.handle(queue, async () => void (done += 1), 5);
  const count = async () => {
    const [row] = await database.query(
      `select count(*)::int as n from pg_stat_activity
       where application_name like 'pgboss%' and datname = current_database()`,
    );
    return Number(row?.['n']);
  };
  await withTransaction(pool, async (tx) => {
    for (let i = 0; i < 40; i += 1) await jobs.send(tx, 'users.level', { userId: String(i) });
  });
  let most = 0;
  while (done < 40) most = Math.max(most, await count());
  expect(most).toBeGreaterThan(1); // it looks at the right ones
  expect(most).toBeLessThanOrEqual(3 + 1); // and the one that sends
  await worker.stop(1_000);
});

it('tries to connect again after the queue was not there', async () => {
  const late = createJobSender(database.config, () => {});
  const send = () => withTransaction(pool, (tx) => late.send(tx, 'photos.clean', {}));
  await database.query('alter schema pgboss rename to elsewhere');
  await expect(send()).rejects.toThrow('pg-boss is not installed');
  await database.query('alter schema elsewhere rename to pgboss');
  await send();
  await late.stop();
});

it('takes as many first jobs at once as there are connections, and more', async () => {
  const fresh = createJobSender(database.config, () => {});
  const send = (index: number) =>
    withTransaction(pool, (tx) => fresh.send(tx, 'photos.remove', { photoIds: [String(index)] }));
  const start = performance.now();
  await Promise.all(Array.from({ length: 30 }, (_, index) => send(index)));
  expect(performance.now() - start).toBeLessThan(3_000); // it used to wait for a free one, and fail
  await fresh.stop();
});
