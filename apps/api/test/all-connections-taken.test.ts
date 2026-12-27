import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

import { loadConfig } from '@app/config';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createFakePayments, startFakeAuth, startFakeStorage } from '@app/providers/testing';
import { Client } from 'pg';
import { beforeEach, expect, inject, it, onTestFinished } from 'vitest';

import { startApi } from '../src/start.ts';

async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

const READY = [200, { status: 'ready' }];
const FINE = [200, { database: 'ok', worker: 'ok', jobs: 'ok' }];

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  onTestFinished(database.drop); // the last of all
  await database.query(`insert into pgboss.job (name, state, completed_on)
    values ('system.heartbeat', 'completed', now())`);
});

/** The whole API. Gives the answer of a path. */
async function start(url: string, poolMax: number) {
  const [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  onTestFinished(async () => {
    await auth.close();
    await storage.close();
  });
  const port = await findPort();
  const config = loadConfig({
    APP_ENV: 'local',
    DATABASE_URL: database.owner.url,
    AUTH_URL: auth.url,
    STORAGE_URL: storage.url,
    API_PORT: String(port),
    CLIENT_ADDRESS: 'forwarded:loopback',
  });
  const { stop } = await startApi(
    { ...config, database: { ...database.config, url, poolMax } },
    {
      logger: createLogger(
        { service: 'api', level: 'info', rawErrorMessages: true },
        { write: () => {} },
      ),
      reportError: () => {},
      payments: createFakePayments().provider,
    },
  );
  onTestFinished(stop);
  return async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return [response.status, await response.json()];
  };
}

/** The address for somebody whom the server gives only so many connections. */
async function limitConnections(limit: number): Promise<string> {
  const name = `few_${randomUUID().slice(0, 8)}`;
  await database.query(`create role ${name} login password 'few' connection limit ${limit}
    in role app_service; alter role ${name} set role = app_service`);
  onTestFinished(async () => {
    const owner = new Client({ connectionString: inject('databaseServerUrl') });
    await owner.connect();
    await owner.query(`drop role ${name}`);
    await owner.end();
  });
  const address = new URL(database.owner.url);
  address.username = name;
  address.password = 'few';
  return address.href;
}

it('still says that the database is well while every request waits for a lock', async () => {
  const ask = await start(database.config.url, 2);
  const holder = new Client({ connectionString: database.owner.url });
  await holder.connect();
  onTestFinished(() => holder.end());
  await holder.query('begin; lock table app.shows in access exclusive mode');
  let isLocked = true;
  // Each gives up after some seconds, and somebody else comes.
  const askAgain = async () => {
    while (isLocked) await ask('/v1/shows');
  };
  const people = Array.from({ length: 6 }, askAgain);
  const countWaiting = async () => {
    const [row] = await database.query(
      `select count(*)::int as waiting from pg_stat_activity
       where datname = current_database() and wait_event_type = 'Lock'`,
    );
    return row?.['waiting'];
  };
  await expect.poll(countWaiting, { timeout: 30_000 }).toBe(2);

  const [ready, status] = [await ask('/ready'), await ask('/status')];
  isLocked = false;
  await holder.query('commit');
  await Promise.all(people);
  expect(ready).toEqual(READY);
  expect(status).toEqual(FINE);
  expect(await ask('/v1/shows')).toMatchObject([200, {}]);
});

it('keeps the connection for its checks: with too few of them somebody else would take the place', async () => {
  const url = await limitConnections(2);
  const ask = await start(url, 1);
  expect(await ask('/ready')).toEqual(READY);
  expect(await ask('/status')).toEqual(FINE);
  expect(await ask('/v1/shows')).toMatchObject([200, {}]);
  const other = new Client({ connectionString: url });
  onTestFinished(() => other.end());
  await expect(other.connect()).rejects.toMatchObject({ code: '53300' });
});

it('checks over the connections of the requests when the server has none left for it', async () => {
  const ask = await start(await limitConnections(1), 1);
  expect(await ask('/v1/shows')).toMatchObject([200, {}]);
  expect(await ask('/ready')).toEqual(READY);
  expect(await ask('/status')).toEqual(FINE);
});
