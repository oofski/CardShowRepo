import { createPool, createReadinessCheck, runMigrations } from '@app/db';
import { createEmptyTestDatabase, createTestDatabase, type TestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { fastify, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { healthRoutes } from '../src/routes/health.ts';

let logs: string[];
const running: { app: FastifyInstance; pool: Pool }[] = [];

/** As after a start: nothing is known yet. */
async function start(database: TestDatabase['config']) {
  const pool = createPool(database, { applicationName: 'test', onConnectionError: () => {} });
  const loggerInstance: FastifyBaseLogger = createLogger(
    { service: 'api', level: 'trace', rawErrorMessages: false },
    { write: (line) => void logs.push(line) },
  );
  const app = fastify({ loggerInstance });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(healthRoutes, { isDatabaseReady: createReadinessCheck(pool), pool });
  running.push({ app, pool });
  const get = async (url: string) => {
    const response = await app.inject(url);
    return [response.statusCode, response.json<unknown>()];
  };
  return { get, pool };
}

beforeEach(() => {
  logs = [];
});
afterEach(async () => {
  vi.useRealTimers();
  for (const { app, pool } of running.splice(0)) {
    await app.close();
    await pool.end();
  }
});

describe('GET /ready', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createEmptyTestDatabase(inject('databaseServerUrl'));
  });
  afterAll(async () => {
    await database.drop();
  });
  const READY = [200, { status: 'ready' }];
  const NOT_MIGRATED = [503, { status: 'not_ready', reason: 'migration' }];

  it('waits for the migration, and needs no restart after it', async () => {
    const { get } = await start(database.config);
    expect(await get('/ready')).toEqual(NOT_MIGRATED);
    expect(logs.join('')).toContain('the migration of this version has not run');

    await runMigrations(database.owner);
    logs = [];
    expect(await get('/ready')).toEqual(READY);
    expect(logs).toEqual([]);
  });

  it('needs the last migration of this version, and accepts the tables of a newer one', async () => {
    await runMigrations(database.owner);
    const [last] = await database.query(
      `delete from drizzle.__drizzle_migrations where created_at =
         (select max(created_at) from drizzle.__drizzle_migrations) returning hash, created_at`,
    );
    expect(await (await start(database.config)).get('/ready')).toEqual(NOT_MIGRATED);

    const add = `insert into drizzle.__drizzle_migrations (hash, created_at) values ($1, $2)`;
    await database.query(add, ['newer', Number(last?.['created_at']) + 1_000]);
    expect(await (await start(database.config)).get('/ready')).toEqual(READY);
  });

  it('says that the database is the problem when it does not answer', async () => {
    const { get } = await start({ url: 'postgres://127.0.0.1:1/none', tls: false, poolMax: 1 });
    expect(await get('/ready')).toEqual([503, { status: 'not_ready', reason: 'database' }]);
  });
});

describe('GET /status', () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await createTestDatabase(inject('databaseServerUrl'));
  });
  afterAll(async () => {
    await database.drop();
  });
  beforeEach(async () => {
    await database.query('delete from pgboss.job');
  });

  const heartbeat = (age: string) =>
    database.query(
      `insert into pgboss.job (name, state, completed_on)
       values ('system.heartbeat', 'completed', now() - $1::interval)`,
      [age],
    );
  const job = (state: string, startAfter: string) =>
    database.query(
      `insert into pgboss.job (name, state, start_after)
       values ('photos.process', $1::pgboss.job_state, now() + $2::interval)`,
      [state, startAfter],
    );
  const ask = async () => (await start(database.config)).get('/status');
  const FINE = { database: 'ok', worker: 'ok', jobs: 'ok' };

  it('is fine while the worker lives and no job is behind', async () => {
    await heartbeat('4 minutes 50 seconds');
    await job('created', '-9 minutes -50 seconds');
    expect(await ask()).toEqual([200, FINE]);
    expect(logs).toEqual([]);
  });

  it.for(['never', '5 minutes 10 seconds'])('says when the worker is gone: %s', async (age) => {
    if (age !== 'never') await heartbeat(age);
    expect(await ask()).toEqual([503, { ...FINE, worker: 'late' }]);
  });

  it('counts only the jobs that are due', async () => {
    await heartbeat('1 minute');
    await job('retry', '1 hour'); // tries again later
    for (const state of ['active', 'completed', 'cancelled', 'failed']) await job(state, '-1 hour');
    expect(await ask()).toEqual([200, FINE]);
    await job('retry', '-10 minutes -10 seconds');
    expect(await ask()).toEqual([503, { ...FINE, jobs: 'late' }]);
  });

  it('says that nobody can save anything, also when that began after the first connection', async () => {
    const setReadOnly = (value: 'on' | 'off') =>
      database.query(`begin read write;
        alter database ${name} set default_transaction_read_only = ${value}; commit`);
    const name = new URL(database.owner.url).pathname.slice(1);
    onTestFinished(async () => {
      await setReadOnly('off');
    });
    await heartbeat('1 minute');
    const { get } = await start(database.config);
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await get('/status')).toEqual([200, FINE]);
    await setReadOnly('on');
    vi.advanceTimersByTime(16_000);
    expect(await get('/status')).toEqual([503, { ...FINE, database: 'read_only' }]);
    expect(await get('/ready')).toEqual([200, { status: 'ready' }]); // people can still look
  });

  it('says it too when the connection itself cannot write', async () => {
    await heartbeat('1 minute');
    const address = new URL(database.config.url);
    const role = address.searchParams.get('options');
    address.searchParams.set('options', `${role} -c default_transaction_read_only=on`);
    const { get } = await start({ ...database.config, url: address.href });
    expect(await get('/status')).toEqual([503, { ...FINE, database: 'read_only' }]);
  });

  it('says that the database is gone', async () => {
    const { get } = await start({ url: 'postgres://127.0.0.1:1/none', tls: false, poolMax: 1 });
    expect(await get('/status')).toEqual([503, { database: 'down', worker: 'late', jobs: 'late' }]);
  });

  it('writes down why the database is gone, and nothing else about it', async () => {
    const address = new URL(database.config.url);
    address.password = 'changed-by-somebody';
    const { get } = await start({ ...database.config, url: address.href });
    expect(await get('/status')).toMatchObject([503, { database: 'down' }]);
    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? '')).toMatchObject({
      err: { code: '28P01', message: '[message removed]' },
      msg: 'the database does not answer',
    });
  });

  it('asks the database once for everybody who comes in 15 seconds', async () => {
    const { get, pool } = await start(database.config);
    const query = vi.spyOn(pool, 'query');
    vi.useFakeTimers({ toFake: ['Date'] });
    const all = await Promise.all(Array.from({ length: 100 }, () => get('/status')));
    expect(new Set(all.map(([status]) => status))).toEqual(new Set([503]));
    await heartbeat('0 minutes');
    vi.advanceTimersByTime(14_000);
    expect(await get('/status')).toMatchObject([503, { worker: 'late' }]);
    expect(query).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(1_500);
    expect(await get('/status')).toEqual([200, FINE]);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
