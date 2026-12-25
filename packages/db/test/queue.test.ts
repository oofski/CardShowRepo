import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { createJobSender, createPool, type JobSender, withTransaction } from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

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
