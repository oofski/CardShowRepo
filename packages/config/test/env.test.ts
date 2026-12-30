import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ConfigError, loadConfig } from '../src/index.ts';

const LOCAL = {
  APP_ENV: 'local',
  DATABASE_URL: 'postgres://postgres:postgres@127.0.0.1:54329/app',
};
const PRODUCTION = {
  APP_ENV: 'production',
  DATABASE_URL: 'postgres://app:hunter2@db.example.com:5432/app',
  SENTRY_DSN: 'https://key@sentry.example.com/1',
  AUTH_URL: 'https://project.supabase.co/auth/v1',
  AUTH_PUBLISHABLE_KEY: 'sb_publishable_1',
  STORAGE_URL: 'https://project.supabase.co/storage/v1',
  SUPABASE_SECRET_KEY: 'sb_secret_1',
  PAYMENTS: 'off',
  CLIENT_ADDRESS: 'forwarded:uniquelocal',
  APP_URL: 'https://app.example.com',
};
const STAGING = {
  ...PRODUCTION,
  APP_ENV: 'staging',
  PAYMENTS: undefined,
  STRIPE_SECRET_KEY: 'sk_test_1',
  STRIPE_WEBHOOK_SECRET: 'whsec_1',
  STRIPE_SUPPRESS_NOTICES: 'true',
};
/** Made for this test, with a key that nobody has kept. */
const CERTIFICATE = readFileSync(
  fileURLToPath(new URL('certificate.pem', import.meta.url)),
  'utf8',
);

function problemsIn(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.message;
    throw error;
  }
  return '';
}

describe('loadConfig', () => {
  it('fills in defaults for a developer machine', () => {
    expect(loadConfig(LOCAL)).toMatchObject({
      isLocal: true,
      logLevel: 'info',
      sentryDsn: undefined,
      database: { tls: false, poolMax: 10 },
      api: { host: '127.0.0.1', port: 3000 },
    });
  });

  it('listens on every interface and always uses TLS when deployed', () => {
    const config = loadConfig(PRODUCTION);
    expect(config.isLocal).toBe(false);
    expect(config.api.host).toBe('0.0.0.0');
    expect(config.database.tls).toEqual({});
  });

  it('uses TLS for a remote database on a developer machine too', () => {
    const { DATABASE_URL } = PRODUCTION;
    expect(loadConfig({ ...LOCAL, DATABASE_URL }).database.tls).toEqual({});
  });

  it('uses the local sign-in server on a developer machine only', () => {
    expect(loadConfig(LOCAL).auth.url).toBe('http://127.0.0.1:54330');
    expect(problemsIn({ ...PRODUCTION, AUTH_URL: undefined })).toContain('AUTH_URL: required');
    const { auth } = loadConfig(PRODUCTION);
    expect(auth.url).toBe('https://project.supabase.co/auth/v1');
  });

  it.each([
    'http://127.0.0.1:54330',
    'https://127.0.0.1:54330',
    'https://localhost/auth/v1',
    'http://project.supabase.co/auth/v1',
    'https://project.supabase.co/auth/v1/',
    'https://project.supabase.co/auth/v1?x=1',
  ])('refuses to trust %s when deployed', (AUTH_URL) => {
    for (const APP_ENV of ['staging', 'production']) {
      expect(problemsIn({ ...PRODUCTION, APP_ENV, AUTH_URL })).toContain('AUTH_URL: ');
    }
  });

  it('uses the local storage server and its public key on a developer machine only', () => {
    const local = loadConfig(LOCAL).storage;
    expect(local.url).toBe('http://127.0.0.1:54332');
    const problems = problemsIn({
      ...PRODUCTION,
      STORAGE_URL: local.url,
      SUPABASE_SECRET_KEY: local.secretKey,
    });
    expect(problems).toContain('STORAGE_URL: must be');
    expect(problems).toContain('SUPABASE_SECRET_KEY: must be');
    expect(problems).not.toContain(local.secretKey);
    const missing = { ...PRODUCTION, STORAGE_URL: undefined, SUPABASE_SECRET_KEY: undefined };
    expect(problemsIn(missing)).toContain('STORAGE_URL: required');
    expect(loadConfig(PRODUCTION).storage.secretKey).toBe('sb_secret_1');
  });

  it('needs Stripe for payments, and only then', () => {
    const none = { secretKey: undefined, webhookSecret: undefined };
    const key = { secretKey: 'sk_test_1', webhookSecret: 'whsec_1' };
    const paymentsOf = (env: Record<string, string | undefined>) => {
      const { payments, stripe } = loadConfig(env);
      return { ...payments, ...stripe };
    };
    // On a developer's machine they follow the key.
    expect(paymentsOf(LOCAL)).toEqual({ isOn: false, ...none });
    expect(paymentsOf({ ...LOCAL, STRIPE_SECRET_KEY: 'sk_test_1' })).toMatchObject({ isOn: true });
    const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET } = STAGING;
    const switchedOff = { ...LOCAL, PAYMENTS: 'off', STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET };
    expect(paymentsOf(switchedOff)).toEqual({ isOn: false, ...key });
    // In staging they are on, until somebody says otherwise. With a key, what has begun can still end.
    expect(paymentsOf(STAGING)).toEqual({ isOn: true, ...key });
    expect(paymentsOf({ ...STAGING, PAYMENTS: 'off' })).toEqual({ isOn: false, ...key });
    const without = { STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '' };
    expect(paymentsOf({ ...STAGING, ...without, PAYMENTS: 'off' })).toEqual({
      isOn: false,
      ...none,
    });
    expect(paymentsOf(PRODUCTION)).toEqual({ isOn: false, ...none });
  });

  it.each([
    ['local', { PAYMENTS: 'on', STRIPE_SECRET_KEY: undefined }, 'STRIPE_SECRET_KEY: required'],
    ['test', { PAYMENTS: 'on', STRIPE_SECRET_KEY: undefined }, 'STRIPE_SECRET_KEY: required'],
    ['staging', { STRIPE_SECRET_KEY: undefined }, 'STRIPE_SECRET_KEY: required'],
    ['staging', { STRIPE_WEBHOOK_SECRET: undefined }, 'STRIPE_WEBHOOK_SECRET: required'],
    ['staging', { STRIPE_SUPPRESS_NOTICES: undefined }, 'STRIPE_SUPPRESS_NOTICES: must be true'],
    [
      'staging',
      { PAYMENTS: 'off', STRIPE_WEBHOOK_SECRET: undefined },
      'STRIPE_WEBHOOK_SECRET: required',
    ],
    ['staging', { PAYMENTS: 'off', STRIPE_SECRET_KEY: undefined }, 'STRIPE_SECRET_KEY: required'],
    ['staging', { PAYMENTS: 'maybe' }, 'PAYMENTS: '],
    ['staging', { APP_URL: undefined }, 'APP_URL: required'],
  ] as const)('does not start in %s with %o', (APP_ENV, change, problem) => {
    const problems = problemsIn({ ...STAGING, APP_ENV, ...change });
    expect(problems.split('\n')).toHaveLength(2);
    expect(problems).toContain(problem);
  });

  it.each([
    [{ PAYMENTS: undefined }, 'PAYMENTS: must be off in production'],
    [{ PAYMENTS: 'on' }, 'PAYMENTS: must be off in production'],
    [{ STRIPE_SECRET_KEY: 'sk_test_HIDDEN' }, 'STRIPE_SECRET_KEY: remove it'],
    [{ STRIPE_WEBHOOK_SECRET: 'whsec_HIDDEN' }, 'STRIPE_WEBHOOK_SECRET: remove it'],
  ])('takes no payments in production, so it does not start with %o', (change, problem) => {
    const problems = problemsIn({ ...PRODUCTION, ...change });
    expect(problems.split('\n')).toHaveLength(2);
    expect(problems).toContain(problem);
    expect(problems).not.toContain('HIDDEN');
  });

  it.each(['sk_live_HIDDEN', 'rk_live_HIDDEN', 'pk_test_HIDDEN', 'HIDDEN'])(
    'refuses %s as the key of Stripe everywhere, without showing it',
    (STRIPE_SECRET_KEY) => {
      for (const APP_ENV of ['local', 'test', 'staging', 'production']) {
        const problems = problemsIn({ ...STAGING, APP_ENV, STRIPE_SECRET_KEY });
        expect(problems).toContain('STRIPE_SECRET_KEY: must be a test key');
        expect(problems).not.toContain('HIDDEN');
      }
    },
  );

  it('runs everywhere without a key for news on phones, and takes only a real one', () => {
    const key = 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw';
    for (const env of [LOCAL, STAGING, PRODUCTION]) {
      expect(loadConfig(env).pushPrivateKey).toBeUndefined();
      expect(loadConfig({ ...env, PUSH_PRIVATE_KEY: key }).pushPrivateKey).toBe(key);
    }
    const [zero, tooLarge] = ['A'.repeat(43), `${'_'.repeat(42)}8`];
    for (const wrong of [zero, tooLarge, key.slice(1), `${key}==`, `${key}A`]) {
      const problems = problemsIn({ ...PRODUCTION, PUSH_PRIVATE_KEY: wrong });
      expect(problems).toContain('PUSH_PRIVATE_KEY: not a key');
      expect(problems).not.toContain(wrong);
    }
  });

  it('also takes a key that the host has made up, in the other spelling of base64', () => {
    const madeUp = '+/WPiYE+n46HLnH0KqZOF1fJJU3MYrct3AELtAQ/oRw=';
    expect(loadConfig({ ...STAGING, PUSH_PRIVATE_KEY: madeUp }).pushPrivateKey).toBe(
      '-_WPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ_oRw',
    );
  });

  it('knows its version, also from a host that builds the image itself', () => {
    expect(loadConfig({ ...STAGING, RELEASE: '', RENDER_GIT_COMMIT: 'c0ff33' }).release).toBe(
      'c0ff33',
    );
    expect(loadConfig({ ...STAGING, RELEASE: 'v1', RENDER_GIT_COMMIT: 'c0ff33' }).release).toBe(
      'v1',
    );
  });

  it.each(['http://app.example.com', 'https://localhost', 'https://app.example.com/'])(
    'refuses %s as the address of the app when deployed',
    (APP_URL) => {
      expect(problemsIn({ ...STAGING, APP_URL })).toContain('APP_URL: ');
    },
  );

  it('asks admins for a second factor when deployed, and never without in production', () => {
    const isNeeded = (env: Record<string, string | undefined>) =>
      loadConfig(env).adminsNeedSecondFactor;
    expect([isNeeded(LOCAL), isNeeded({ ...LOCAL, ADMIN_SECOND_FACTOR: 'required' })]).toEqual([
      false,
      true,
    ]);
    expect([isNeeded(STAGING), isNeeded({ ...STAGING, ADMIN_SECOND_FACTOR: 'off' })]).toEqual([
      true,
      false,
    ]);
    expect(isNeeded(PRODUCTION)).toBe(true);
    expect(problemsIn({ ...PRODUCTION, ADMIN_SECOND_FACTOR: 'off' })).toContain(
      'ADMIN_SECOND_FACTOR: cannot be off',
    );
    expect(problemsIn({ ...LOCAL, ADMIN_SECOND_FACTOR: 'maybe' })).toContain(
      'ADMIN_SECOND_FACTOR: ',
    );
  });

  it('knows whose addresses belong to the team, and nobody without the setting', () => {
    expect(loadConfig(LOCAL).teamEmailDomain).toBeUndefined();
    expect(loadConfig({ ...PRODUCTION, TEAM_EMAIL_DOMAIN: '' }).teamEmailDomain).toBeUndefined();
    const set = { ...PRODUCTION, TEAM_EMAIL_DOMAIN: 'Dealt.Example' };
    expect(loadConfig(set).teamEmailDomain).toBe('dealt.example');
  });

  it('makes the address of the test world from the present ones, and only the name is another', () => {
    expect(loadConfig(PRODUCTION).testWorld).toBeUndefined();
    expect(loadConfig({ ...PRODUCTION, TESTING_DATABASE: '' }).testWorld).toBeUndefined();
    const owner = 'postgres://postgres:hunter3@db.example.com:5432/app';
    const set = { ...PRODUCTION, MIGRATE_DATABASE_URL: owner, TESTING_DATABASE: 'testing' };
    const { testWorld, database, migrateDatabase } = loadConfig(set);
    const others = { mustBe: 'testing', poolMax: 2 };
    expect(testWorld).toEqual({
      database: {
        ...database,
        ...others,
        url: 'postgres://app:hunter2@db.example.com:5432/testing',
      },
      migrateDatabase: {
        ...migrateDatabase,
        ...others,
        url: 'postgres://postgres:hunter3@db.example.com:5432/testing',
      },
    });
    expect(database).not.toHaveProperty('mustBe');
    // On a developer's machine there is no other owner.
    const local = loadConfig({ ...LOCAL, TESTING_DATABASE: 'testing' }).testWorld;
    expect(local?.migrateDatabase.url).toBe('postgres://postgres:postgres@127.0.0.1:54329/testing');
  });

  it.each([
    ['of the services', { DATABASE_URL: 'postgres://app:x@db.example.com:5432/dealt' }],
    ['written another way', { DATABASE_URL: 'postgres://app:x@db.example.com:5432/%64ealt' }],
    ['of the migration', { MIGRATE_DATABASE_URL: 'postgres://app:x@db.example.com:5432/dealt' }],
    // Without a name Postgres takes that of the user.
    ['that nobody has written', { DATABASE_URL: 'postgres://dealt:x@db.example.com:5432' }],
    ['that nobody has written', { DATABASE_URL: 'postgres://dealt:x@db.example.com:5432/' }],
  ])('refuses the real database as the test world: the name %s', (_name, addresses) => {
    const problems = problemsIn({ ...PRODUCTION, ...addresses, TESTING_DATABASE: 'dealt' });
    expect(problems).toContain('TESTING_DATABASE: is the real database');
    expect(problems).not.toContain('dealt');
    expect(problemsIn({ ...PRODUCTION, ...addresses, TESTING_DATABASE: 'testing' })).toBe('');
  });

  it('lists every problem at once', () => {
    const problems = problemsIn({ API_PORT: 'http' });
    expect(problems).toContain('APP_ENV: required');
    expect(problems).toContain('DATABASE_URL: required');
    expect(problems).toContain('API_PORT: ');
  });

  it.each([
    ['DATABASE_POOL_MAX', ['0', '101', '2.5', 'many'], ['1', '100']],
    ['API_PORT', ['0', '65536', '30.5', 'http'], ['1', '65535']],
    [
      'TEAM_EMAIL_DOMAIN',
      [
        'example',
        '@dealt.example',
        'pat@dealt.example',
        '*.example',
        'https://dealt.example',
        '.dealt.example',
        'dealt.example.',
        'dealt.example, example.com',
        'de\u0430lt.example',
      ],
      ['dealt.example', 'mail.dealt-cards.example'],
    ],
    [
      'TESTING_DATABASE',
      [
        'postgres',
        'template0',
        'template1',
        'Testing',
        'test-world',
        'test world',
        'testing/app',
        'testing?host=x',
        '"testing"',
        '%74',
        'a'.repeat(64), // Postgres would cut it, and it would be another one
      ],
      ['testing', 'test_world_2', '2', 'a'.repeat(63)],
    ],
    ['LOG_LEVEL', ['verbose', 'INFO'], ['debug', 'silent']],
    [
      'STORAGE_URL',
      ['storage', 'ftp://storage.example.com', 'http://127.0.0.1:1/', 'http://127.0.0.1:1/a?b=c'],
      ['http://127.0.0.1:1/storage/v1'],
    ],
    // With anything else, messages of Stripe would get into our log.
    ['STRIPE_SUPPRESS_NOTICES', ['false', '1', 'yes', 'TRUE'], ['true']],
  ])('takes only what %s can be', (name, wrong, right) => {
    for (const value of wrong) {
      const problems = problemsIn({ ...LOCAL, [name]: value }).split('\n');
      expect([value, ...problems.slice(1)]).toEqual([
        value,
        expect.stringContaining(`  - ${name}: `),
      ]);
    }
    for (const value of right) expect(problemsIn({ ...LOCAL, [name]: value })).toBe('');
  });

  it('requires error reporting in production, and not where a few people try it', () => {
    expect(problemsIn({ ...PRODUCTION, SENTRY_DSN: '' })).toContain('SENTRY_DSN: required');
    expect(loadConfig({ ...STAGING, SENTRY_DSN: undefined }).sentryDsn).toBeUndefined();
  });

  it.each(['sslmode=disable', 'sslmode=require', 'host=elsewhere.example.com'])(
    'rejects a database URL with ?%s, which would override our settings',
    (parameter) => {
      for (const name of ['DATABASE_URL', 'MIGRATE_DATABASE_URL']) {
        const url = `${PRODUCTION.DATABASE_URL}?${parameter}`;
        expect(problemsIn({ ...PRODUCTION, [name]: url })).toContain(`  - ${name}: remove`);
      }
    },
  );

  it('refuses the port that shares connections between transactions, when deployed', () => {
    const url = 'postgres://app:hunter2@db.example.com:6543/app';
    for (const name of ['DATABASE_URL', 'MIGRATE_DATABASE_URL']) {
      expect(problemsIn({ ...PRODUCTION, [name]: url })).toContain(`  - ${name}: port 6543`);
      expect(problemsIn({ ...LOCAL, [name]: url })).toBe('');
    }
  });

  it('keeps the address for migrations apart', () => {
    expect(loadConfig(PRODUCTION).migrateDatabase).toBeUndefined();
    const MIGRATE_DATABASE_URL = 'postgres://owner:x@db.example.com:5432/app';
    const { database, migrateDatabase } = loadConfig({ ...PRODUCTION, MIGRATE_DATABASE_URL });
    expect(database.url).toBe(PRODUCTION.DATABASE_URL);
    expect(migrateDatabase).toEqual({ ...database, url: MIGRATE_DATABASE_URL });
  });

  it('takes a certificate in one line too, and nothing that is none', () => {
    const tls = (DATABASE_CA_CERT: string) =>
      loadConfig({ ...PRODUCTION, DATABASE_CA_CERT }).database.tls;
    expect(tls(CERTIFICATE)).toEqual({ ca: CERTIFICATE });
    expect(tls(CERTIFICATE.replaceAll('\n', '\\n'))).toEqual({ ca: CERTIFICATE });
    for (const wrong of ['x', '-----BEGIN CERTIFICATE-----', CERTIFICATE.slice(0, 200)]) {
      expect(problemsIn({ ...PRODUCTION, DATABASE_CA_CERT: wrong })).toContain(
        'DATABASE_CA_CERT: not a certificate',
      );
    }
  });

  it('has to be told how to find the address of a caller when deployed', () => {
    const read = (CLIENT_ADDRESS: string) =>
      loadConfig({ ...PRODUCTION, CLIENT_ADDRESS }).clientAddress;
    expect(loadConfig(LOCAL).clientAddress).toEqual({ from: 'socket' });
    expect(problemsIn({ ...PRODUCTION, CLIENT_ADDRESS: '' })).toContain('CLIENT_ADDRESS: required');
    expect(problemsIn({ ...STAGING, CLIENT_ADDRESS: '' })).toContain('CLIENT_ADDRESS: required');
    expect(read('socket')).toEqual({ from: 'socket' });
    expect(read('header:Fly-Client-IP')).toEqual({ from: 'header', name: 'fly-client-ip' });
    expect(read('forwarded:loopback, 10.0.0.0/8,2001:db8::/32,192.0.2.7')).toEqual({
      from: 'forwarded',
      trusted: ['loopback', '10.0.0.0/8', '2001:db8::/32', '192.0.2.7'],
    });
  });

  it.each([
    'forwarded',
    'forwarded:',
    'forwarded:true',
    'forwarded:1',
    'forwarded:loopback,',
    'forwarded:0.0.0.0/0',
    'forwarded:::/0',
    'forwarded:10.0.0.0/33',
    'forwarded:10.0.0.0/8/8',
    'forwarded:proxy.example.com',
    'header',
    'header:',
    'header:x forwarded for',
    'Socket',
    'none',
  ])('refuses %s as the way to the address of a caller', (CLIENT_ADDRESS) => {
    expect(problemsIn({ ...PRODUCTION, CLIENT_ADDRESS })).toContain('CLIENT_ADDRESS: must be');
  });

  it.each([
    'https://acme.sentry.io/projects/card-show',
    'https://sentry.example.com/1',
    'https://key@sentry.example.com/',
    'https://a-b@sentry.example.com/1',
  ])('rejects %s as a DSN, because the SDK would report nothing', (SENTRY_DSN) => {
    expect(problemsIn({ ...PRODUCTION, SENTRY_DSN })).toContain('SENTRY_DSN: not a Sentry DSN');
  });

  it('never repeats a value, because some of them are secrets', () => {
    const problems = problemsIn({
      APP_ENV: 'HIDDEN-env',
      DATABASE_URL: 'mysql://app:HIDDEN-password@db/app',
      MIGRATE_DATABASE_URL: 'mysql://owner:HIDDEN-password@db/app',
      DATABASE_CA_CERT: 'HIDDEN-cert',
      CLIENT_ADDRESS: 'HIDDEN-address',
      PAYMENTS: 'HIDDEN-payments',
      SENTRY_DSN: 'HIDDEN-dsn',
      STRIPE_SECRET_KEY: 'sk_live_HIDDEN',
      STRIPE_WEBHOOK_SECRET: 'HIDDEN-webhook',
      PUSH_PRIVATE_KEY: 'HIDDEN-push',
    });
    expect(problems.split('\n')).toHaveLength(11);
    expect(problems).not.toContain('HIDDEN');
  });
});
