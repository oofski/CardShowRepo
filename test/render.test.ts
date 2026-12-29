import { randomBytes } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';

import { loadConfig } from '@app/config';
import { findOwnerProblem } from '@app/db';
import { describe, expect, inject, it, vi } from 'vitest';

import { readSettings } from '../apps/web/src/server/settings.ts';
import { startPooler } from './pooler.ts';
import { type Asked, readServices } from './render.ts';

/** What a person types into the form of Render (docs/RENDER.md). */
const TYPED: Asked = {
  DATABASE_URL: `postgres://app_service.abcd:${'x1'.repeat(15)}@pooler.example.com:5432/postgres`,
  MIGRATE_DATABASE_URL: 'postgres://postgres.abcd:HIDDEN@pooler.example.com:5432/postgres',
  AUTH_URL: 'https://abcd.supabase.co/auth/v1',
  AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
  STORAGE_URL: 'https://abcd.supabase.co/storage/v1',
  SUPABASE_SECRET_KEY: 'sb_secret_1',
  SUPPORT_EMAIL: 'help@example.com',
  APP_URL: 'https://cards.example.com',
  TEST_ACCOUNTS: '12025550101, 12025550102',
};
const services = readServices(TYPED, () => randomBytes(32).toString('base64'));
const settingsOf = (name: string) => services.find((service) => service.name === name)?.settings;

describe('render.yaml', () => {
  it('has all settings that each service needs, and they are right', () => {
    const url = 'https://cards.example.com';
    const [api, worker, setUp] = ['api', 'worker', 'set-up'].map((name) =>
      loadConfig(settingsOf(`dealt-cards-${name}`) ?? {}),
    );
    for (const config of [api, worker, setUp]) {
      expect(config).toMatchObject({
        appEnv: 'staging',
        appUrl: url,
        payments: { isOn: false },
        adminsNeedSecondFactor: true,
        release: 'c0ff33',
        clientAddress: { from: 'header', name: 'cf-connecting-ip' },
      });
    }
    expect(api?.pushPrivateKey).toMatch(/^[\w-]{43}$/);
    expect(worker?.pushPrivateKey).toBe(api?.pushPrivateKey);

    const web = readSettings(settingsOf('dealt-cards') ?? {}, { terms: [], privacy: [] });
    expect(web).toMatchObject({
      isDeployed: true,
      site: { appUrl: url, isOpen: false, isInSearch: false },
      settings: {
        apiUrl: 'https://dealt-cards-api.onrender.com',
        release: 'c0ff33',
        hasMailCodes: false, // nobody sends mails there
      },
    });
  });

  it('gives the owner of the tables only to the job that a person starts', () => {
    const knowing = services.filter(({ settings }) => 'MIGRATE_DATABASE_URL' in settings);
    expect(knowing.map(({ name, type }) => [name, type])).toEqual([['dealt-cards-set-up', 'cron']]);
  });

  // apps/worker/scripts/set-up.ts and docs/RENDER.md tell a person where to correct one.
  it('asks for each value once, at the service that the guide names', () => {
    expect(services.map(({ name, typed }) => [name, typed])).toEqual([
      ['dealt-cards', ['APP_URL', 'SUPPORT_EMAIL']],
      [
        'dealt-cards-api',
        ['DATABASE_URL', 'AUTH_URL', 'AUTH_PUBLISHABLE_KEY', 'STORAGE_URL', 'SUPABASE_SECRET_KEY'],
      ],
      ['dealt-cards-worker', []],
      ['dealt-cards-set-up', ['MIGRATE_DATABASE_URL', 'TEST_ACCOUNTS']],
    ]);
  });

  it('asks for each secret, and has none', () => {
    const file = readFileSync(new URL('../render.yaml', import.meta.url), 'utf8');
    expect(file).not.toMatch(/sb_secret|sb_publishable|sk_test|whsec|postgres:\/\/|PRIVATE KEY/);
  });

  it('puts nothing online by itself', () => {
    expect(services.map(({ deploys }) => deploys)).toEqual(services.map(() => 'off'));
  });

  it('listens where Render looks', () => {
    expect(settingsOf('dealt-cards-api')?.['PORT']).toBe(
      `${loadConfig(settingsOf('dealt-cards-api') ?? {}).api.port}`,
    );
  });
});

// Render gives all settings of a service to the build too, as build arguments, and only a file that names one keeps it.
it('no image can keep a setting', () => {
  const files = globSync('{Dockerfile,*/Dockerfile,apps/*/Dockerfile}', {
    cwd: new URL('..', import.meta.url),
  });
  expect(files.length).toBeGreaterThanOrEqual(3);
  for (const file of files) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const named = Array.from(text.matchAll(/^\s*ARG\s+(\w+)/gim), ([, name]) => name);
    expect(named.filter((name) => name !== 'RELEASE')).toEqual([]);
  }
});

describe('the button behind a pooler that others have locked', () => {
  const owner = new URL(inject('databaseServerUrl'));
  async function lockedFor(ms: number) {
    const pooler = await startPooler(0, Number(owner.port), ms);
    const at = (password: string) => {
      const url = new URL(owner);
      Object.assign(url, { port: `${pooler.port}`, password });
      return { url: url.href, tls: false as const };
    };
    const onWait = vi.fn<() => void>();
    const patience = { forMs: 600, everyMs: 100, onWait };
    for (let i = 0; i < 5; i += 1) {
      expect(await findOwnerProblem(at('hunter2'), patience)).toBe('password');
    }
    expect(onWait).not.toHaveBeenCalled(); // a wrong password does not get better
    const answer = await findOwnerProblem(at(owner.password), patience);
    pooler.stop();
    return { answer, waited: onWait.mock.calls.length };
  }

  it('waits, and does not say that the right address is wrong', async () => {
    const { answer, waited } = await lockedFor(300);
    expect(answer).toBeUndefined();
    expect(waited).toBeGreaterThan(1);
  });

  it('gives up at some point, and says why', async () => {
    expect((await lockedFor(60_000)).answer).toBe('locked');
  });
});
