import { spawnSync } from 'node:child_process';

import { expect, it } from 'vitest';

it.for(['api', 'worker'])('the %s does not start in production, with all settings', (app) => {
  const env = {
    PATH: process.env['PATH'],
    APP_ENV: 'production',
    DATABASE_URL: 'postgres://app:x@db.example.com:5432/app',
    SENTRY_DSN: 'https://key@sentry.example.com/1',
    AUTH_URL: 'https://project.supabase.co/auth/v1',
    AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
    STORAGE_URL: 'https://project.supabase.co/storage/v1',
    SUPABASE_SECRET_KEY: 'sb_secret_1',
    STRIPE_SECRET_KEY: 'sk_test_1',
    STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_SUPPRESS_NOTICES: 'true',
    APP_URL: 'https://app.example.com',
  };
  const { status, stderr } = spawnSync(process.execPath, [`apps/${app}/src/main.ts`], {
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
  expect(stderr).toContain('Production has to wait until a person allows real payments');
  expect(status).toBe(1);
});
