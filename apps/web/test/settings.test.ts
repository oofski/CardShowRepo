import { describe, expect, it } from 'vitest';

import { policyFor } from '../src/server/policy.ts';
import { readSettings, type WebConfig } from '../src/server/settings.ts';

const PRODUCTION = {
  APP_ENV: 'production',
  API_URL: 'https://app.example.com',
  AUTH_URL: 'https://project.supabase.co/auth/v1',
  AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
  STORAGE_URL: 'https://project.supabase.co/storage/v1',
  SENTRY_DSN: 'https://key@sentry.example.com/1',
  SUPPORT_EMAIL: 'help@example.com',
};
type Env = Record<string, string | undefined>;

function read(env: Env): WebConfig {
  const found = readSettings(env);
  if ('problems' in found) throw new Error(found.problems.join('\n'));
  return found;
}
const problemsIn = (env: Env) => {
  const found = readSettings(env);
  return 'problems' in found ? found.problems : [];
};

describe('settings of the web app', () => {
  it('needs nothing but its kind on a developer’s machine', () => {
    expect(read({ APP_ENV: 'local' })).toMatchObject({
      isDeployed: false,
      hasServiceWorker: true,
      settings: {
        appName: 'Show Floor',
        apiUrl: 'http://127.0.0.1:3000',
        authUrl: 'http://127.0.0.1:54330',
        storageOrigin: 'http://127.0.0.1:54332',
        stripeKey: undefined,
      },
    });
  });

  it('takes the settings of production', () => {
    expect(problemsIn(PRODUCTION)).toEqual([]);
    expect(read(PRODUCTION).settings.storageOrigin).toBe('https://project.supabase.co');
  });

  it.each(Object.keys(PRODUCTION))('production does not start without %s', (name) => {
    for (const missing of [undefined, '']) {
      expect(problemsIn({ ...PRODUCTION, [name]: missing })).toEqual([
        expect.stringMatching(new RegExp(`^${name}: required`)),
      ]);
    }
  });

  it.each([
    { APP_ENV: 'live' },
    { API_URL: 'http://app.example.com' },
    { API_URL: 'https://127.0.0.1' },
    { API_URL: 'https://app.example.com/' },
    { AUTH_URL: 'http://127.0.0.1:54330' },
    { STORAGE_URL: 'not an address' },
    { SENTRY_DSN: 'https://sentry.example.com' },
    { SUPPORT_EMAIL: 'nobody' },
    { TERMS_URL: 'http://example.com/terms' },
    { SERVICE_WORKER: 'false' },
    { APP_NAME: 'x'.repeat(31) },
    // The keys that open everything, in the place of those that everybody may read.
    { AUTH_PUBLISHABLE_KEY: 'sb_secret_hunter2' },
    { STRIPE_PUBLISHABLE_KEY: 'sk_test_hunter2' },
    // Nobody pays in production yet.
    { STRIPE_PUBLISHABLE_KEY: 'pk_test_hunter2' },
    { STRIPE_PUBLISHABLE_KEY: 'pk_live_hunter2' },
    // It has no use for these.
    { DATABASE_URL: 'postgres://app:hunter2@db.example.com/app' },
    { MIGRATE_DATABASE_URL: 'postgres://app:hunter2@db.example.com/app' },
    { SUPABASE_SECRET_KEY: 'sb_secret_hunter2' },
    { STRIPE_SECRET_KEY: 'sk_test_hunter2' },
    { STRIPE_WEBHOOK_SECRET: 'whsec_hunter2' },
    { PUSH_PRIVATE_KEY: 'hunter2' },
  ])('names what is wrong and not its value: %j', (change) => {
    const [name = '', value = ''] = Object.entries(change)[0] ?? [];
    const problems = problemsIn({ ...PRODUCTION, ...change });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(new RegExp(`^${name}: `));
    expect(problems[0]).not.toContain(value);
  });

  it('refuses a secret everywhere, and says all that is wrong at once', () => {
    expect(problemsIn({ STRIPE_SECRET_KEY: 'sk_test_1', API_URL: 'x' })).toEqual([
      expect.stringContaining('STRIPE_SECRET_KEY'),
      expect.stringContaining('APP_ENV: required'),
      expect.stringContaining('API_URL'),
    ]);
  });
});

describe('policy', () => {
  const partsOf = (env: Env) => policyFor('number', read(env)).split('; ');

  it('is this one in production, word for word', () => {
    expect(partsOf(PRODUCTION)).toEqual([
      "default-src 'none'",
      "script-src 'self' 'nonce-number' 'strict-dynamic' 'wasm-unsafe-eval'",
      "style-src 'self' 'nonce-number'",
      "connect-src 'self' https://app.example.com https://project.supabase.co https://sentry.example.com",
      "img-src 'self' blob: data: https://project.supabase.co",
      "font-src 'self'",
      "media-src 'self' blob:",
      "manifest-src 'self'",
      "worker-src 'self'",
      "form-action 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      'upgrade-insecure-requests',
    ]);
    // A developer's machine has no https.
    expect(partsOf({ APP_ENV: 'local' })).not.toContain('upgrade-insecure-requests');
  });

  it('lets Stripe and Cloudflare in only with their keys', () => {
    const staging = { ...PRODUCTION, APP_ENV: 'staging' };
    const stripe = partsOf({ ...staging, STRIPE_PUBLISHABLE_KEY: 'pk_test_1' });
    expect(stripe).toContain(
      'frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com',
    );
    expect(stripe.join()).toMatch(/connect-src [^,]* https:\/\/api\.stripe\.com/);
    const cloudflare = partsOf({ ...staging, TURNSTILE_SITE_KEY: '0x1' });
    expect(cloudflare).toContain('frame-src https://challenges.cloudflare.com');
    expect(cloudflare.join()).toMatch(/connect-src [^,]* https:\/\/challenges\.cloudflare\.com/);
  });
});
