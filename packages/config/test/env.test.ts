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
      APP_ENV: 'SECRET-env',
      DATABASE_URL: 'mysql://app:SECRET-password@db/app',
      DATABASE_CA_CERT: 'SECRET-cert',
      SENTRY_DSN: 'SECRET-dsn',
    });
    expect(problems.split('\n')).toHaveLength(5);
    expect(problems).not.toContain('SECRET');
  });
});
