import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import { type AppConfig, businessConfig, type DatabaseConfig, loadConfig } from '@app/config';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import { createLogger } from '@app/observability';
import {
  createFakePayments,
  type FakeAuth,
  type FakeAuthUser,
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

/** An account with a confirmed email address and phone number. */
async function addAccount({ isAdmin = false } = {}): Promise<FakeAuthUser> {
  const user = auth.addUser();
  await database.query(
    `insert into app.users (id, handle, display_name, verification_level, is_admin, age_confirmed, age_confirmed_at)
     values ($1, $2, 'Someone', 1, $3, 18, now())`,
    [user.id, `u_${user.id.slice(0, 8)}`, isAdmin],
  );
  return user;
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
    // There is no key of Stripe, so payments are off. Otherwise the empty body would be what is wrong.
    const bid = await fetch(`${url}/v1/bids`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${await auth.tokenFor(await addAccount())}`,
        'content-type': 'application/json',
      },
      body: '{}',
    });
    expect(await bid.json()).toMatchObject({ error: { code: 'payments_off' } });
    // And no grader has allowed us to ask, so the app offers it for none.
    expect(await (await fetch(`${url}/v1/settings`)).json()).toMatchObject({ graderChecks: [] });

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

  it('goes by the settings for the address of a caller and for the second factor of an admin', async () => {
    const { reported, url } = await start(
      {
        isLocal: false,
        adminsNeedSecondFactor: true,
        clientAddress: { from: 'header', name: 'x-client' },
      },
      database.config,
    );
    const admin = await addAccount({ isAdmin: true });
    const ask = async (address: string) => {
      const authorization = `Bearer ${await auth.tokenFor(admin)}`;
      const headers = { authorization, 'x-client': address };
      return (await fetch(`${url}/v1/admin/overview`, { headers })).json();
    };
    expect(await ask('203.0.113.7')).toMatchObject({ error: { code: 'second_factor_required' } });
    admin.hasSecondFactor = true;
    expect(await ask('203.0.113.7')).toMatchObject({ yourNetwork: '203.0.113.7' });
    expect(reported()).toEqual([]);
    await ask('10.0.0.1'); // nobody comes from there, except on a developer's machine
    expect(reported()).toEqual(['ClientAddressWrong: CLIENT_ADDRESS does not fit this host']);
  });

  it('gives out the public key for news on phones, and never the secret one', async () => {
    // Both are from the example of RFC 8291.
    const pushPrivateKey = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
    const pushKey =
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
    const { url, lines } = await start({ pushPrivateKey }, database.config);
    const text = await (await fetch(`${url}/v1/settings`)).text();
    expect(JSON.parse(text)).toMatchObject({ pushKey });
    expect(text + lines.join()).not.toContain(pushPrivateKey);
    const without = await start({}, database.config);
    expect(await (await fetch(`${without.url}/v1/settings`)).json()).toMatchObject({
      pushKey: null,
    });
  });

  it('limits how often somebody asks', async () => {
    const { url } = await start({}, database.config);
    const authorization = `Bearer ${await auth.tokenFor(await addAccount())}`;
    const headers = { authorization, 'content-type': 'application/json' };
    const [{ max } = { max: 0 }] = businessConfig.limits.routes.conversations;
    const answers = await Promise.all(
      Array.from({ length: max + 1 }, () =>
        fetch(`${url}/v1/threads`, { method: 'POST', headers, body: '{}' }),
      ),
    );
    const statuses = answers.map(({ status }) => status).toSorted((a, b) => a - b);
    expect(statuses).toEqual([...Array.from({ length: max }, () => 400), 429]);
  });

  it('is not ready any more once the database is gone', async () => {
    const own = await createTestDatabase(inject('databaseServerUrl'));
    const { url } = await start({}, own.config);
    const look = async () => {
      const response = await fetch(`${url}/ready`);
      return [response.status, await response.json()];
    };
    expect(await look()).toEqual([200, { status: 'ready' }]);
    await own.drop();
    expect(await look()).toMatchObject([503, { reason: 'database' }]);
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
