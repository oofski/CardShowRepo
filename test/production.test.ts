import { spawnSync } from 'node:child_process';

import { expect, it } from 'vitest';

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
    const { status, stderr } = spawnSync(process.execPath, [`apps/${app}/src/main.ts`], {
      env: { PATH: process.env['PATH'], ...PRODUCTION, ...change },
      encoding: 'utf8',
      timeout: 10_000,
    });
    expect(stderr).toContain(problem);
    expect(stderr).not.toContain('HIDDEN');
    expect(status).toBe(1);
  },
);
