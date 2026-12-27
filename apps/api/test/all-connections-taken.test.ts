import { once } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

import { loadConfig } from '@app/config';
import { createTestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createFakePayments, startFakeAuth, startFakeStorage } from '@app/providers/testing';
import { Client } from 'pg';
import { expect, inject, it, onTestFinished } from 'vitest';

import { startApi } from '../src/start.ts';

async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

it('still says that the database is well while every request waits for a lock', async () => {
  const database = await createTestDatabase(inject('databaseServerUrl'));
  onTestFinished(database.drop);
  const [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  onTestFinished(async () => {
    await auth.close();
    await storage.close();
  });
  await database.query(`insert into pgboss.job (name, state, completed_on)
    values ('system.heartbeat', 'completed', now())`);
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
    { ...config, database: { ...database.config, poolMax: 2 } },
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
  const ask = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    return [response.status, await response.json()];
  };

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
  expect(ready).toEqual([200, { status: 'ready' }]);
  expect(status).toEqual([200, { database: 'ok', worker: 'ok', jobs: 'ok' }]);
  expect(await ask('/v1/shows')).toMatchObject([200, {}]);
});
