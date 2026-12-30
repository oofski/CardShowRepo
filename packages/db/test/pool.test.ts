import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';

import { sql } from 'drizzle-orm';
import { DatabaseError, type Pool } from 'pg';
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
} from 'vitest';

import {
  createPool,
  createReadinessCheck,
  isDatabaseBusy,
  isDatabaseMissing,
  withReserve,
  withTransaction,
} from '../src/index.ts';
import { createEmptyTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
let connectionErrors: string[];

beforeAll(async () => {
  database = await createEmptyTestDatabase(inject('databaseServerUrl'));
  await database.query(
    'create table notes (body text not null); grant all on notes to app_service',
  );
});
afterAll(async () => {
  await database.drop();
});
beforeEach(async () => {
  await database.query('truncate notes');
  connectionErrors = [];
  pool = createPool(
    { ...database.config, poolMax: 2 },
    { applicationName: 'under-test', onConnectionError: (code) => connectionErrors.push(code) },
  );
});
afterEach(async () => {
  await pool.end();
});

/** What a database restart looks like from here. */
async function dropConnections(): Promise<void> {
  await database.query(
    `select pg_terminate_backend(pid) from pg_stat_activity
     where application_name = 'under-test' and datname = current_database()`,
  );
}

describe('createPool', () => {
  it('limits how long one statement and one lock can take, on every connection', async () => {
    const settings = `select current_setting('statement_timeout') as statement,
      current_setting('lock_timeout') as lock,
      current_setting('max_parallel_workers_per_gather') as workers`;
    const both = await Promise.all([1, 2].map(() => pool.query(settings)));
    expect(pool.totalCount).toBe(2);
    for (const { rows } of both)
      expect(rows).toEqual([{ statement: '15s', lock: '4s', workers: '0' }]);
  });

  it('survives losing its idle connections', async () => {
    await pool.query('select 1');
    await dropConnections();
    await expect.poll(() => connectionErrors).toContain('57P01'); // terminated by an administrator
    expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
  });
});

// R5 of the test world (D73). A pooler that does not look at the name would bring it into the real database.
describe('a pool that must be in one database', () => {
  const open = (mustBe: string, url = database.config.url) => {
    const own = createPool(
      { ...database.config, url, mustBe },
      { applicationName: 'must be', onConnectionError: () => {} },
    );
    onTestFinished(() => own.end());
    return own;
  };
  const name = () => new URL(database.config.url).pathname.slice(1);

  it('works there, and gives up in any other one before it has asked anything', async () => {
    expect((await open(name()).query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    const lost = open('testing');
    for (let i = 0; i < 4; i += 1) {
      const wrong = lost.query(`insert into notes values ('from the test world')`);
      await expect(wrong).rejects.toThrow('This is another database');
      const inTransaction = withTransaction(lost, (tx) => tx.execute(add('also not')));
      await expect(inTransaction).rejects.toThrow('This is another database');
    }
    expect(await notes()).toEqual([]);
    expect(lost.totalCount).toBe(0);
  });

  it('says so in a way that names neither of the two', async () => {
    const error: unknown = await open('testing')
      .query('select 1')
      .catch((failure: unknown) => failure);
    expect(isDatabaseMissing(error)).toBe(true);
    expect(isDatabaseBusy(error)).toBe(false);
    expect(String(error)).not.toMatch(/testing|test_/);
  });

  it('knows a database that is not there, is shut, has no tables or gives no rights', async () => {
    const address = new URL(database.config.url);
    address.pathname = '/there_is_none';
    const shut = await createEmptyTestDatabase(inject('databaseServerUrl'));
    onTestFinished(() => shut.drop());
    const nameOfShut = new URL(shut.config.url).pathname.slice(1);
    await database.query(`alter database ${nameOfShut} allow_connections false`);
    const asked = [
      open('there_is_none', address.href).query('select 1'),
      open(nameOfShut, shut.config.url).query('select 1'),
      open(name()).query('select from app.users'),
      open(name()).query('create schema mine'),
    ];
    const errors = await Promise.all(asked.map((one) => one.catch((error: unknown) => error)));
    expect(errors.map(isDatabaseMissing)).toEqual([true, true, true, true]);
    const typo: unknown = await open(name())
      .query('selct 1')
      .catch((error: unknown) => error);
    expect(isDatabaseMissing(typo)).toBe(false);
  });

  it('lets go of its connections as soon as it is told to', async () => {
    const own = createPool(database.config, {
      applicationName: 'short',
      onConnectionError: () => {},
      idleTimeoutMs: 100,
    });
    onTestFinished(() => own.end());
    await own.query('select 1');
    expect(own.totalCount).toBe(1);
    await expect.poll(() => own.totalCount).toBe(0);
  });
});

const add = (body: string) => sql`insert into notes values (${body})`;
const notes = () => database.query('select body from notes order by body');

describe('withTransaction', () => {
  it('commits what the work did and returns its result', async () => {
    const result = await withTransaction(pool, async (tx) => {
      await tx.execute(add('a'));
      await tx.execute(add('b'));
      return 'done';
    });
    expect(result).toBe('done');
    expect(await notes()).toEqual([{ body: 'a' }, { body: 'b' }]);
  });

  it('undoes everything when the work fails, and passes the error on', async () => {
    const failure = new Error('stop');
    const attempt = withTransaction(pool, async (tx) => {
      await tx.execute(add('a'));
      throw failure;
    });
    await expect(attempt).rejects.toBe(failure);
    expect(await notes()).toEqual([]);
  });

  it('survives losing the connection halfway, more often than the pool has connections', async () => {
    for (let i = 0; i < 4; i++) {
      const attempt = withTransaction(pool, async (tx) => {
        await tx.execute(add('a'));
        await dropConnections();
        await tx.execute(add('b'));
      });
      await expect(attempt).rejects.toThrow('Failed query');
    }
    expect(await notes()).toEqual([]);
    await withTransaction(pool, (tx) => tx.execute(add('after')));
    expect(await notes()).toEqual([{ body: 'after' }]);
  });

  it('does not reuse a connection that is still busy after a timeout', async () => {
    pool.options.query_timeout = 200; // 20 seconds in createPool()
    const attempt = withTransaction(pool, (tx) => tx.execute(sql`select pg_sleep(2)`));
    await expect(attempt).rejects.toThrow('Failed query');
    await withTransaction(pool, (tx) => tx.execute(add('after')));
    expect(await notes()).toEqual([{ body: 'after' }]);
  });
});

describe('a row that somebody holds for long', () => {
  const NAMES = Array.from({ length: 10 }, (_, index) => `buyer ${index}`);
  const change = (name: string) => sql`update notes set body = ${name} where body = 'the item'`;

  it('stops only those who want it, and everybody else is served in the meantime', async () => {
    pool.options.max = NAMES.length; // as many as the API has
    await database.query(`insert into notes values ('the item')`);
    const holder = await pool.connect();
    await holder.query(`begin; select from notes where body = 'the item' for update`);
    const start = performance.now();
    const passed = () => performance.now() - start;
    const outcomes = NAMES.map((name) =>
      withTransaction(pool, (tx) => tx.execute(change(name))).then(
        () => 'changed',
        (error: unknown) => (isDatabaseBusy(error) ? 'busy' : error),
      ),
    );
    await expect.poll(() => pool.waitingCount).toBe(1); // the holder has one of the ten
    const others = await Promise.all(NAMES.map(() => pool.query('select 1')));
    expect(others.map(({ rowCount }) => rowCount)).toEqual(NAMES.map(() => 1));
    expect(passed()).toBeLessThan(5_000); // then they would have given up
    expect(await Promise.all(outcomes)).toEqual(NAMES.map(() => 'busy'));

    await holder.query('commit');
    holder.release();
    await withTransaction(pool, (tx) => tx.execute(change('sold')));
    expect(await notes()).toEqual([{ body: 'sold' }]);
  });

  it('also when it is a lock that only we know, such as the one of the catalog', async () => {
    const lock = sql`select pg_advisory_xact_lock(1)`;
    const wait = withTransaction(pool, async (tx) => {
      await tx.execute(lock);
      await withTransaction(pool, (other) => other.execute(lock));
    });
    const error: unknown = await wait.catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: { code: '55P03' } });
    expect(isDatabaseBusy(error)).toBe(true);
  });
});

/** Word for word from supabase/supavisor:2.9.5. */
const POOLER_IS_FULL =
  '(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 21';

describe('withReserve', () => {
  /** A server that lets nobody in. */
  async function refuse(code: string, message: string) {
    const fields = Buffer.from(`SFATAL\0C${code}\0M${message}\0\0`);
    const head = Buffer.from('E....');
    head.writeInt32BE(fields.length + 4, 1);
    const server = createServer((socket) => {
      socket.once('data', () => socket.end(Buffer.concat([head, fields])));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const url = `postgres://user@127.0.0.1:${port}/app`;
    const refused = createPool(
      { url, tls: false, poolMax: 1 },
      { applicationName: 'x', onConnectionError: () => {} },
    );
    onTestFinished(async () => {
      await refused.end();
      server.close();
    });
    return withReserve(refused, pool).query({ text: 'select 1 as one' });
  }

  it.for([
    ['53300', 'sorry, too many clients already'],
    ['XX000', POOLER_IS_FULL],
  ] as const)('asks the others when there is no connection left: %s', async ([code, message]) => {
    expect((await refuse(code, message)).rows).toEqual([{ one: 1 }]);
  });

  it.for(['28P01', '57P03', 'XX000'])(
    'asks nobody else when it is something else: %s',
    async (code) => {
      await expect(refuse(code, 'no')).rejects.toMatchObject({ code });
    },
  );
});

describe('isDatabaseBusy', () => {
  const failureOf = (work: Promise<unknown>): Promise<unknown> =>
    work.then(
      () => new Error('It did not fail'),
      (error: unknown) => error,
    );
  const at = (url: string) =>
    createPool(
      { url, tls: false, poolMax: 1 },
      { applicationName: 'x', onConnectionError: () => {} },
    );

  it('knows a server that is not there', async () => {
    const nobody = at('postgres://user@127.0.0.1:1/app');
    expect(isDatabaseBusy(await failureOf(nobody.query('select 1')))).toBe(true);
    const failure = await failureOf(withTransaction(nobody, (tx) => tx.execute(sql`select 1`)));
    expect(isDatabaseBusy(failure)).toBe(true);
    await nobody.end();
  });

  it('knows a server that goes away, before and after it has answered', async () => {
    const silent = createServer((socket) => void socket.once('data', () => socket.destroy()));
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const closing = at(`postgres://user@127.0.0.1:${port}/app`);
    expect(isDatabaseBusy(await failureOf(closing.query('select 1')))).toBe(true);
    await closing.end();
    silent.close();

    const work = withTransaction(pool, async (tx) => {
      await dropConnections();
      await tx.execute(sql`select 1`);
    });
    expect(isDatabaseBusy(await failureOf(work))).toBe(true);
    const client = await pool.connect();
    const running = failureOf(client.query('select pg_sleep(5)'));
    await dropConnections();
    expect(isDatabaseBusy(await running)).toBe(true);
    expect(isDatabaseBusy(await failureOf(client.query('select 1')))).toBe(true); // it is dead
    client.release(true);
  });

  it('knows a pool without a free connection', async () => {
    const clients = [await pool.connect(), await pool.connect()];
    pool.options.connectionTimeoutMillis = 100;
    expect(isDatabaseBusy(await failureOf(pool.query('select 1')))).toBe(true);
    for (const client of clients) client.release();
  });

  it('knows a query that takes too long for the server', async () => {
    const work = withTransaction(pool, async (tx) => {
      await tx.execute(sql`set local statement_timeout = 100`);
      await tx.execute(sql`select pg_sleep(2)`);
    });
    expect(isDatabaseBusy(await failureOf(work))).toBe(true);
  });

  it('knows a query that takes too long for us', async () => {
    pool.options.query_timeout = 200;
    expect(isDatabaseBusy(await failureOf(pool.query('select pg_sleep(2)')))).toBe(true);
  });

  it('knows a database that is full, which Supabase makes read-only', async () => {
    const work = withTransaction(pool, async (tx) => {
      await tx.execute(sql`set transaction read only`);
      await tx.execute(add('a'));
    });
    const error = await failureOf(work);
    expect(error).toMatchObject({ cause: { code: '25006' } });
    expect(isDatabaseBusy(error)).toBe(true);
  });

  it('knows a transaction that was idle for too long', async () => {
    const work = withTransaction(pool, async (tx) => {
      await tx.execute(sql`set local idle_in_transaction_session_timeout = 50`);
      await setTimeout(200);
      await tx.execute(sql`select 1`);
    });
    expect(isDatabaseBusy(await failureOf(work))).toBe(true);
  });

  it('knows two transactions that wait for each other', async () => {
    await database.query(`insert into notes values ('a'), ('b')`);
    const lock = (body: string) => sql`select from notes where body = ${body} for update`;
    const hasFirst = { a: Promise.withResolvers<void>(), b: Promise.withResolvers<void>() };
    const both = (['a', 'b'] as const).map((mine) => {
      const other = mine === 'a' ? 'b' : 'a';
      return withTransaction(pool, async (tx) => {
        await tx.execute(lock(mine));
        hasFirst[mine].resolve();
        await hasFirst[other].promise;
        await tx.execute(lock(other));
      });
    });
    const failures = (await Promise.allSettled(both)).filter(({ status }) => status === 'rejected');
    expect(failures).toMatchObject([{ reason: { cause: { code: '40P01' } } }]);
    expect(failures.map((one) => 'reason' in one && isDatabaseBusy(one.reason))).toEqual([true]);
  });

  it('knows each way in which the network can fail', () => {
    // Made up: a machine that has a network cannot make most of these.
    const lost = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'];
    const noWay = ['EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'];
    const isKnown = (code: string) => isDatabaseBusy(Object.assign(new Error('no'), { code }));
    expect([...lost, ...noWay].filter((code) => !isKnown(code))).toEqual([]);
  });

  it('knows a server with too many connections, or one that is starting', () => {
    for (const code of ['53300', '57P03', '08006']) {
      const error = Object.assign(new DatabaseError('no', 0, 'error'), { code });
      expect(isDatabaseBusy(error)).toBe(true);
    }
  });

  it('knows the pooler of Supabase when it has no place left', () => {
    const say = (message: string) =>
      Object.assign(new DatabaseError(message, 0, 'error'), { code: 'XX000' });
    expect(isDatabaseBusy(say(POOLER_IS_FULL))).toBe(true);
    expect(isDatabaseBusy(say('cache lookup failed for relation 1'))).toBe(false);
  });

  it('takes nothing else for it: the same request would fail again', async () => {
    await database.query('create unique index on notes (body)');
    await withTransaction(pool, (tx) => tx.execute(add('a')));
    const others = [
      await failureOf(withTransaction(pool, (tx) => tx.execute(add('a')))),
      await failureOf(pool.query('selct 1')),
      await failureOf(pool.query('select * from nowhere')),
      await failureOf(withTransaction(pool, () => Promise.reject(new Error('timeout')))),
      // Somebody else is away, and not the database.
      new Error('Stripe', { cause: Object.assign(new Error('no'), { code: 'ECONNREFUSED' }) }),
      undefined,
      'timeout exceeded when trying to connect',
    ];
    expect(others.map(isDatabaseBusy)).toEqual(others.map(() => false));
    await database.query('drop index notes_body_idx');
  });
});

describe('createReadinessCheck', () => {
  it('is true while the database answers', async () => {
    expect(await createReadinessCheck(pool)()).toBe(true);
  });

  describe('with a server that accepts connections and never answers', () => {
    const sockets: Socket[] = [];
    let silent: Server;
    let silentPool: Pool;

    beforeAll(async () => {
      silent = createServer((socket) => sockets.push(socket));
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as AddressInfo;
      silentPool = createPool(
        { url: `postgres://user@127.0.0.1:${port}/app`, tls: false, poolMax: 2 },
        { applicationName: 'silent', onConnectionError: () => {} },
      );
    });
    afterAll(async () => {
      for (const socket of sockets) socket.destroy();
      silent.close();
      await silentPool.end();
    });

    it('is false within its time limit', async () => {
      const isReady = createReadinessCheck(silentPool, 200);
      const startedAt = performance.now();
      expect(await Promise.all([isReady(), isReady(), isReady()])).toEqual([false, false, false]);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(silentPool.totalCount).toBe(1); // probes share one connection
    });
  });
});
