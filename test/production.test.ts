import { spawnSync } from 'node:child_process';

import { createEmptyTestDatabase } from '@app/db/testing';
import { expect, inject, it } from 'vitest';

/** Everything that production needs. Nothing answers at these addresses. */
const PRODUCTION = {
  APP_ENV: 'production',
  PAYMENTS: 'off',
  DATABASE_URL: 'postgres://app:x@db.example.com:5432/app',
  SENTRY_DSN: 'https://key@sentry.example.com/1',
  AUTH_URL: 'https://project.supabase.co/auth/v1',
  AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
  STORAGE_URL: 'https://project.supabase.co/storage/v1',
  SUPABASE_SECRET_KEY: 'sb_secret_1',
  CLIENT_ADDRESS: 'forwarded:uniquelocal',
  APP_URL: 'https://app.example.com',
};

const start = (script: string, change: Record<string, string>) =>
  spawnSync(process.execPath, [script], {
    env: { PATH: process.env['PATH'], ...PRODUCTION, ...change },
    encoding: 'utf8',
    timeout: 10_000,
  });

const apps = ['api', 'worker'] as const;
const wrong = [
  [{ PAYMENTS: 'on' }, 'PAYMENTS: must be off in production'],
  [{ PAYMENTS: '' }, 'PAYMENTS: must be off in production'],
  [{ STRIPE_SECRET_KEY: 'sk_test_HIDDEN' }, 'STRIPE_SECRET_KEY: remove it'],
  [{ STRIPE_SECRET_KEY: 'sk_live_HIDDEN' }, 'STRIPE_SECRET_KEY: must be a test key'],
  [{ CLIENT_ADDRESS: '' }, 'CLIENT_ADDRESS: required'],
] as const;

it.for(apps.flatMap((app) => wrong.map(([change, problem]) => ({ app, change, problem }))))(
  'the $app does not start in production with $change',
  ({ app, change, problem }) => {
    const { status, stderr } = start(`apps/${app}/src/main.ts`, change);
    expect(stderr).toContain(problem);
    expect(stderr).not.toContain('HIDDEN');
    expect(status).toBe(1);
  },
);

// Messages do not get into the log here, so docs/RUNBOOK.md names what these two write instead.
it('the migration says that it needs the owner of the tables', () => {
  const { status, stderr } = start('packages/db/scripts/migrate.ts', { MIGRATE_DATABASE_URL: '' });
  expect(stderr).toContain('MIGRATE_DATABASE_URL: required');
  expect(status).toBe(1);
});

it('the worker says that the migration of its version is missing', async () => {
  const database = await createEmptyTestDatabase(inject('databaseServerUrl'));
  const { status, stdout } = start('apps/worker/src/main.ts', { DATABASE_URL: database.owner.url });
  await database.drop();
  expect(stdout).toContain('"code":"migration_missing"');
  expect(status).toBe(1);
});
