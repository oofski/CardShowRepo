import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';

import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import { createDatabase, createPool, createReadinessCheck, withTransaction } from '../src/index.ts';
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
  it('limits how long the server works on one statement', async () => {
    const result = await createDatabase(pool).execute(sql`show statement_timeout`);
    expect(result.rows).toEqual([{ statement_timeout: '15s' }]);
  });

  it('survives losing its idle connections', async () => {
    await pool.query('select 1');
    await dropConnections();
    await expect.poll(() => connectionErrors).toContain('57P01'); // terminated by an administrator
    expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
  });
});

describe('withTransaction', () => {
  const add = (body: string) => sql`insert into notes values (${body})`;
  const notes = () => database.query('select body from notes order by body');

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
