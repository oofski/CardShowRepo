import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';

import {
  createEmptyTestDatabase,
  createTestDatabase,
  sendTestJob,
  type TestDatabase,
} from '@app/db/testing';
import {
  type FakeAuth,
  type FakeAuthUser,
  type FakeStorage,
  startFakeAuth,
  startFakeStorage,
} from '@app/providers/testing';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished } from 'vitest';

// R10, and R5 in the services (D73): the real world does not need the test world. Both services as a host starts them.

let real: TestDatabase;
let auth: FakeAuth;
let storage: FakeStorage;
let admin: FakeAuthUser;
beforeAll(async () => {
  real = await createTestDatabase(inject('databaseServerUrl'));
  [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  storage.bucket = {};
  admin = auth.addUser({ hasSecondFactor: true });
  await real.query(
    `insert into app.users (id, handle, display_name, verification_level, is_admin, age_confirmed, age_confirmed_at)
     values ($1, 'an_admin', 'Pat', 1, true, 18, now())`,
    [admin.id],
  );
});
afterAll(async () => {
  await real.drop();
  await auth.close();
  await storage.close();
});

const nameOf = ({ owner }: TestDatabase) => new URL(owner.url).pathname.slice(1);

async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

async function start(service: 'api' | 'worker', testing: string) {
  const port = await findPort();
  const running = spawn(process.execPath, [`apps/${service}/src/main.ts`], {
    env: {
      PATH: process.env['PATH'],
      APP_ENV: 'local',
      DATABASE_URL: real.owner.url,
      TESTING_DATABASE: testing,
      AUTH_URL: auth.url,
      STORAGE_URL: storage.url,
      // As the stand-in for the storage wants it.
      SUPABASE_SECRET_KEY: 'sb_secret_test',
      API_PORT: String(port),
    },
  });
  onTestFinished(() => void running.kill('SIGKILL'));
  let output = '';
  for (const stream of [running.stdout, running.stderr]) {
    stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  }
  await expect.poll(() => output, { timeout: 15_000 }).toContain(`${service} ready`);
  return {
    output: () => output,
    ask: async (path: string, method = 'GET') => {
      const authorization = `Bearer ${await auth.tokenFor(admin)}`;
      const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { authorization },
      });
      const text = await answer.text();
      return { status: answer.status, body: JSON.parse(text) as Record<string, unknown> };
    },
    end: async () => {
      const ended = once(running, 'exit');
      running.kill('SIGTERM');
      return (await ended)[0] as number;
    },
  };
}

/** An empty one, as before the migration has run. */
async function makeOld(): Promise<string> {
  const database = await createEmptyTestDatabase(inject('databaseServerUrl'));
  onTestFinished(() => database.drop());
  return nameOf(database);
}
/** One that somebody has closed to work on it. */
async function makeShut(): Promise<string> {
  const name = await makeOld();
  await real.query(`alter database ${name} allow_connections false`);
  return name;
}
const WRONG: [name: string, make: () => Promise<string>][] = [
  ['is not there', async () => 'there_is_none'],
  ['is too old', makeOld],
  ['takes no connections', makeShut],
];

describe.each(WRONG)('a test world whose database %s', (_name, makeIt) => {
  it('stops neither the API nor the worker, and only testing says that it is not possible', async () => {
    const name = await makeIt();
    const [api, worker] = [await start('api', name), await start('worker', name)];
    expect(await api.ask('/ready')).toEqual({ status: 200, body: { status: 'ready' } });
    expect((await api.ask('/v1/shows')).status).toBe(200);
    expect((await api.ask('/v1/me')).status).toBe(200);
    expect(await api.ask('/v1/admin/testing')).toEqual({ status: 200, body: { isOn: true } });
    const away = { status: 503, body: { error: { code: 'unavailable' } } };
    expect(await api.ask('/v1/admin/testing', 'POST')).toMatchObject(away);
    // Whoever has a pair already, from better days.
    const [pair] = await real.query(
      'select buyer_id from app.test_pairs where admin_user_id = $1',
      [admin.id],
    );
    const person = String(pair?.['buyer_id']);
    for (const path of ['/me', '/listings', '/items']) {
      const answer = await api.ask(`/v1/testing/${person}${path}`);
      expect([path, answer]).toMatchObject([path, away]);
    }
    expect((await api.ask('/ready')).status).toBe(200);

    await expect.poll(worker.output, { timeout: 10_000 }).toContain('The test world has no worker');
    const id = await sendTestJob(real, 'system.heartbeat', {});
    const isDone = 'select from pgboss.job where id = $1 and state = $2';
    await expect
      .poll(async () => (await real.query(isDone, [id, 'completed'])).length, { timeout: 10_000 })
      .toBe(1);
    expect([await api.end(), await worker.end()]).toEqual([0, 0]);
  });
});

it('works when all is well, with few connections, and each service names them', async () => {
  const database = await createTestDatabase(inject('databaseServerUrl'));
  const [api, worker] = [
    await start('api', nameOf(database)),
    await start('worker', nameOf(database)),
  ];
  const { status, body } = await api.ask('/v1/admin/testing', 'POST');
  expect(status).toBe(200);
  const { buyer } = body as { buyer: { id: string } };
  const many = Array.from({ length: 12 }, () => api.ask(`/v1/testing/${buyer.id}/listings`));
  expect((await Promise.all(many)).map((answer) => answer.status)).toEqual(many.map(() => 200));
  const rows = await database.query(
    `select application_name as name, count(*)::int as n from pg_stat_activity
     where datname = current_database() and pid <> pg_backend_pid() group by 1 order by 1`,
  );
  expect(rows.map(({ name }) => name)).toEqual(['api-testing', 'worker-testing']);
  const [ofApi, ofWorker] = rows.map(({ n }) => Number(n));
  expect(ofApi).toBeLessThanOrEqual(3);
  expect(ofWorker).toBeLessThanOrEqual(4);
  // Nobody in the real database has these names.
  const elsewhere = await real.query(
    `select from pg_stat_activity where datname = current_database() and application_name like '%testing'`,
  );
  expect(elsewhere).toEqual([]);
  expect([await api.end(), await worker.end()]).toEqual([0, 0]);
  await database.drop();
});
