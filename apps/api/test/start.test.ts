import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { type AppConfig, type DatabaseConfig, loadConfig } from '@app/config';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import {
  createFakePayments,
  type FakeAuth,
  type FakeStorage,
  startFakeAuth,
  startFakeStorage,
} from '@app/providers/testing';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from 'vitest';

import { startApi, type Surroundings } from '../src/start.ts';

let database: TestDatabase;
let auth: FakeAuth;
let storage: FakeStorage;
/** Takes a connection and never says anything. */
let silent: Server;
let env: Record<string, string>;
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  [auth, storage] = [await startFakeAuth(), await startFakeStorage()];
  silent = createServer(() => {}).listen(0, '127.0.0.1');
  await once(silent, 'listening');
  env = {
    APP_ENV: 'local',
    DATABASE_URL: database.owner.url,
    AUTH_URL: auth.url,
    STORAGE_URL: storage.url,
    APP_URL: 'https://app.example.com/cards',
    API_PORT: String(await findPort()),
  };
});
afterAll(async () => {
  silent.close();
  await database.drop();
  await auth.close();
  await storage.close();
});

async function findPort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

/** The process as a host starts it. */
async function startProcess(more: Record<string, string> = {}) {
  const process_ = spawn(process.execPath, [`${import.meta.dirname}/../src/main.ts`], {
    env: { PATH: process.env['PATH'], ...env, ...more },
  });
  onTestFinished(() => void process_.kill('SIGKILL'));
  let output = '';
  for (const stream of [process_.stdout, process_.stderr]) {
    stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  }
  await expect.poll(() => output, { timeout: 10_000 }).toContain('api ready');
  return {
    output: () => output,
    /** Gives its exit code, and how long that took. */
    end: async () => {
      const startedAt = performance.now();
      const ended = once(process_, 'exit');
      process_.kill('SIGTERM');
      const [code] = (await ended) as [number | null];
      return { code, ms: performance.now() - startedAt };
    },
  };
}

describe('the process', () => {
  it('serves, finishes what has begun when it is told to stop, and ends without an error', async () => {
    const api = await startProcess();
    const url = `http://127.0.0.1:${env['API_PORT']}`;
    expect((await fetch(`${url}/ready`)).status).toBe(200);
    const headers = { origin: 'https://app.example.com' }; // only the start of APP_URL
    const asked = await fetch(`${url}/v1/shows`, { headers });
    expect(asked.headers.get('access-control-allow-origin')).toBe('https://app.example.com');

    const holder = new Client({ connectionString: database.owner.url });
    await holder.connect();
    await holder.query('begin; lock table app.shows in access exclusive mode');
    const slow = fetch(`${url}/v1/shows`);
    await sleep(200);
    const ended = api.end();
    await sleep(500);
    await holder.query('commit');
    await holder.end();
    expect((await slow).status).toBe(200);
    expect((await ended).code).toBe(0);
    expect(api.output()).toContain('shutdown complete');
    expect(api.output()).not.toContain('is not set up right');
  });

  it('does not wait with its end for a service that says nothing', async () => {
    const nowhere = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
    const api = await startProcess({ AUTH_URL: `${nowhere}/auth/v1`, STORAGE_URL: nowhere });
    const { code, ms } = await api.end();
    expect(code).toBe(0);
    expect(ms).toBeLessThan(2_000);
  });
});

describe('the start', () => {
  /** Two of them can run in one process, as in later tests. */
  async function start(change: Partial<AppConfig>, database_: DatabaseConfig) {
    const reportError = vi.fn<Surroundings['reportError']>();
    const lines: string[] = [];
    const config = { ...loadConfig(env), ...change, database: database_ };
    const api = { host: '127.0.0.1', port: await findPort() };
    const logger = createLogger(
      { service: 'api', level: 'info', rawErrorMessages: true },
      { write: (line) => void lines.push(line) },
    );
    const payments = createFakePayments({ canAsk: false, isOn: false }).provider;
    const { stop } = await startApi({ ...config, api }, { logger, reportError, payments });
    onTestFinished(stop);
    const reported = () => reportError.mock.calls.map(([error]) => String(error));
    return { reported, lines, url: `http://127.0.0.1:${api.port}` };
  }

  it('says when the database gives the app more rights than it needs', async () => {
    const [owner, service, local] = [
      await start({ isLocal: false }, database.owner),
      await start({ isLocal: false }, database.config),
      await start({}, database.owner),
    ];
    await expect
      .poll(owner.reported)
      .toEqual([
        'Error: The database: the app owns its tables',
        'Error: The database: the app can change its history',
      ]);
    await sleep(300);
    expect([service.reported(), local.reported()]).toEqual([[], []]);
    // Each of them counts and answers for itself.
    for (const { url } of [owner, service, local]) {
      expect((await fetch(`${url}/ready`)).status).toBe(200);
      expect((await fetch(`${url}/v1/shows`)).status).toBe(200);
    }
  });

  it('says what is wrong at Supabase, and does not stop for it', async () => {
    auth.settings.mailer_autoconfirm = true;
    onTestFinished(() => void (auth.settings.mailer_autoconfirm = false));
    const { reported } = await start({}, database.config);
    await expect
      .poll(reported)
      .toEqual(['Error: Supabase Auth: it does not confirm email addresses']);
  });
});
