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
  STRIPE_SECRET_KEY: 'sk_test_1',
  STRIPE_WEBHOOK_SECRET: 'whsec_1',
  STRIPE_SUPPRESS_NOTICES: 'true',
  APP_URL: 'https://app.example.com',
};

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

  it('needs Stripe when deployed, and not on a developer machine', () => {
    const none = { secretKey: undefined, webhookSecret: undefined };
    expect(loadConfig(LOCAL)).toMatchObject({ stripe: none, appUrl: 'http://127.0.0.1:3001' });
    const { APP_ENV: _, ...staging } = PRODUCTION;
    expect(loadConfig({ APP_ENV: 'staging', ...staging })).toMatchObject({
      stripe: { secretKey: 'sk_test_1', webhookSecret: 'whsec_1' },
      appUrl: 'https://app.example.com',
    });
    for (const name of [
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_SUPPRESS_NOTICES',
      'APP_URL',
    ]) {
      const problems = problemsIn({ APP_ENV: 'staging', ...staging, [name]: undefined });
      expect(problems.split('\n')).toHaveLength(2);
      expect(problems).toContain(`${name}: `);
    }
  });

  it.each(['sk_live_HIDDEN', 'rk_live_HIDDEN', 'pk_test_HIDDEN', 'HIDDEN'])(
    'refuses %s as the key of Stripe everywhere, without showing it',
    (STRIPE_SECRET_KEY) => {
      for (const APP_ENV of ['local', 'test', 'staging', 'production']) {
        const problems = problemsIn({ ...PRODUCTION, APP_ENV, STRIPE_SECRET_KEY });
        expect(problems).toContain('STRIPE_SECRET_KEY: must be a test key');
        expect(problems).not.toContain('HIDDEN');
      }
    },
  );

  it.each(['http://app.example.com', 'https://localhost', 'https://app.example.com/'])(
    'refuses %s as the address of the app when deployed',
    (APP_URL) => {
      expect(problemsIn({ ...PRODUCTION, APP_ENV: 'staging', APP_URL })).toContain('APP_URL: ');
    },
  );

  it('asks admins for a second factor when deployed, and never without in production', () => {
    const isNeeded = (env: Record<string, string>) => loadConfig(env).adminsNeedSecondFactor;
    expect([isNeeded(LOCAL), isNeeded({ ...LOCAL, ADMIN_SECOND_FACTOR: 'required' })]).toEqual([
      false,
      true,
    ]);
    const staging = { ...PRODUCTION, APP_ENV: 'staging' };
    expect([isNeeded(staging), isNeeded({ ...staging, ADMIN_SECOND_FACTOR: 'off' })]).toEqual([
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

  it('lists every problem at once', () => {
    const problems = problemsIn({ API_PORT: 'http' });
    expect(problems).toContain('APP_ENV: required');
    expect(problems).toContain('DATABASE_URL: required');
    expect(problems).toContain('API_PORT: ');
  });

  it('requires error reporting when deployed', () => {
    expect(problemsIn({ ...PRODUCTION, SENTRY_DSN: '' })).toContain('SENTRY_DSN: required');
    expect(problemsIn({ ...PRODUCTION, APP_ENV: 'staging', SENTRY_DSN: undefined })).toContain(
      'SENTRY_DSN: required',
    );
  });

  it.each(['sslmode=disable', 'sslmode=require', 'host=elsewhere.example.com'])(
    'rejects a database URL with ?%s, which would override our settings',
    (parameter) => {
      const DATABASE_URL = `${PRODUCTION.DATABASE_URL}?${parameter}`;
      expect(problemsIn({ ...PRODUCTION, DATABASE_URL })).toContain('DATABASE_URL: ');
    },
  );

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
      DATABASE_CA_CERT: 'HIDDEN-cert',
      SENTRY_DSN: 'HIDDEN-dsn',
      STRIPE_SECRET_KEY: 'sk_live_HIDDEN',
      STRIPE_WEBHOOK_SECRET: 'HIDDEN-webhook',
    });
    expect(problems.split('\n')).toHaveLength(7);
    expect(problems).not.toContain('HIDDEN');
  });
});
