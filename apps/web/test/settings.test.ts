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
  APP_URL: 'https://cards.example.com',
};
const NO_TEXTS = { terms: [], privacy: [] };
type Env = Record<string, string | undefined>;

function read(env: Env): WebConfig {
  const found = readSettings(env, NO_TEXTS);
  if ('problems' in found) throw new Error(found.problems.join('\n'));
  return found;
}
const problemsIn = (env: Env) => {
  const found = readSettings(env, NO_TEXTS);
  return 'problems' in found ? found.problems : [];
};

describe('settings of the web app', () => {
  it('needs nothing but its kind on a developer’s machine', () => {
    expect(read({ APP_ENV: 'local' })).toMatchObject({
      isDeployed: false,
      hasServiceWorker: true,
      settings: {
        appName: 'Dealt Cards',
        apiUrl: 'http://127.0.0.1:3000',
        authUrl: 'http://127.0.0.1:54330',
        storageOrigin: 'http://127.0.0.1:54332',
        hasMailCodes: true,
        stripeKey: undefined,
      },
      site: { appUrl: 'http://127.0.0.1:3001', isInSearch: false, isOpen: false, formerHosts: [] },
    });
  });

  it('takes the settings of production', () => {
    expect(problemsIn(PRODUCTION)).toEqual([]);
    expect(read(PRODUCTION).settings.storageOrigin).toBe('https://project.supabase.co');
  });

  it('needs no error reporting where a few people try it', () => {
    expect(problemsIn({ ...PRODUCTION, APP_ENV: 'staging', SENTRY_DSN: undefined })).toEqual([]);
  });

  it('can do without mails where a few people try it, and never in production', () => {
    const staging = { ...PRODUCTION, APP_ENV: 'staging' };
    expect(read({ ...staging, MAIL_CODES: 'off' }).settings.hasMailCodes).toBe(false);
    for (const MAIL_CODES of [undefined, '', 'on']) {
      expect(read({ ...staging, MAIL_CODES }).settings.hasMailCodes).toBe(true);
      expect(read({ ...PRODUCTION, MAIL_CODES }).settings.hasMailCodes).toBe(true);
    }
    expect(problemsIn({ ...PRODUCTION, MAIL_CODES: 'off' })).toEqual([
      'MAIL_CODES: remove it, real people sign in with a code that they get by mail',
    ]);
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
    { APP_URL: 'http://cards.example.com' },
    { APP_URL: 'https://cards.example.com/' },
    { APP_URL: 'https://localhost:3001' },
    { APP_URL: 'cards.example.com' },
    { SEARCH_ENGINES: 'leave' },
    { SEARCH_ENGINES: 'true' },
    { WEBSITE: 'closed' },
    { MAIL_CODES: 'false' },
    // Real people have no test number.
    { MAIL_CODES: 'off' },
    { MICROSOFT_SIGN_IN: 'yes' },
    { FORMER_APP_URLS: 'pilot.example.net' },
    { FORMER_APP_URLS: 'https://pilot.example.net https://old.example.org/' },
    // It would send everybody round and round.
    { FORMER_APP_URLS: 'https://CARDS.example.com' },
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

  it('is not open, and in no search engine, until somebody says so', () => {
    expect(read(PRODUCTION).site).toEqual({
      appUrl: 'https://cards.example.com',
      isInSearch: false,
      isOpen: false,
      formerHosts: [],
    });
    expect(read({ ...PRODUCTION, WEBSITE: 'coming-soon' }).site.isOpen).toBe(false);
    expect(read({ ...PRODUCTION, WEBSITE: 'open' }).site.isOpen).toBe(true);
    expect(read({ ...PRODUCTION, MICROSOFT_SIGN_IN: 'on' }).settings.hasMicrosoft).toBe(true);
    expect(read({ ...PRODUCTION, MICROSOFT_SIGN_IN: 'off' }).settings.hasMicrosoft).toBe(false);
    expect(read({ ...PRODUCTION, SEARCH_ENGINES: 'off' }).site.isInSearch).toBe(false);
    expect(read({ ...PRODUCTION, SEARCH_ENGINES: 'on' }).site.isInSearch).toBe(true);
    // As the API reads it.
    const { site } = read({ ...PRODUCTION, APP_URL: 'https://Cards.Example.com:443/cards' });
    expect(site.appUrl).toBe('https://cards.example.com');
  });

  it('knows the addresses of before', () => {
    expect(read(PRODUCTION).site.formerHosts).toEqual([]);
    const FORMER_APP_URLS = ' https://Pilot.example.net,https://old.example.org:8443 ';
    const { site, settings } = read({ ...PRODUCTION, FORMER_APP_URLS });
    expect(site.formerHosts).toEqual(['pilot.example.net', 'old.example.org:8443']);
    // The app reads the signs of booths, and those of before name them.
    expect(settings.formerHosts).toEqual(site.formerHosts);
  });

  it('gives the app the days of our texts, and nothing that is only for the website', () => {
    const legal = { terms: ['2027-03-01'], privacy: ['2027-03-01', '2027-06-01'] };
    const found = readSettings({ ...PRODUCTION, SEARCH_ENGINES: 'on', WEBSITE: 'open' }, legal);
    expect(found).toMatchObject({ settings: legal });
    // Else every phone would load the app again on the day when the website opens.
    expect('settings' in found && JSON.stringify(found.settings)).not.toMatch(
      /search|open|cards\.example\.com/i,
    );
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
