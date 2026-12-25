import { z } from 'zod';

/**
 * Settings that differ between environments. The rest of the code gets the parsed AppConfig and never
 * reads process.env itself.
 */
const envSchema = z.object({
  /** Has no default: a deployment that forgets it must not run with developer settings. */
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  /** PEM text of the certificate authority that signed the database's certificate. */
  DATABASE_CA_CERT: z.string().startsWith('-----BEGIN CERTIFICATE-----').optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  API_HOST: z.string().optional(),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  /** Checked here because the SDK ignores a DSN it cannot read, and then reports nothing. */
  SENTRY_DSN: z
    .string()
    .regex(/^https?:\/\/\w+@[\w.-]+(:\d+)?\/(.*\/)?\d+$/, 'not a Sentry DSN')
    .optional(),
  /** The version that is running, such as a git commit. Shown on error reports. */
  RELEASE: z.string().optional(),
});

export type AppEnv = z.infer<typeof envSchema>['APP_ENV'];

export interface DatabaseConfig {
  url: string;
  /** false only for a database on this machine. */
  tls: false | { ca?: string };
  poolMax: number;
}

export interface AppConfig {
  appEnv: AppEnv;
  /** True on a developer's machine and in tests, where all data is made up. */
  isLocal: boolean;
  logLevel: string;
  release: string | undefined;
  sentryDsn: string | undefined;
  database: DatabaseConfig;
  api: { host: string; port: number };
}

/** Names the variables that are wrong, never their values: some of them are secrets. */
export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(`Invalid environment variables:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  // An empty value in a .env file or a hosting dashboard means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => {
        const name = issue.path.join('.');
        return present[name] === undefined ? `${name}: required` : `${name}: ${issue.message}`;
      }),
    );
  }

  const values = parsed.data;
  const isLocal = values.APP_ENV === 'local' || values.APP_ENV === 'test';
  const databaseUrl = new URL(values.DATABASE_URL);
  const problems: string[] = [];
  if (!isLocal && values.SENTRY_DSN === undefined) {
    problems.push(`SENTRY_DSN: required when APP_ENV is ${values.APP_ENV}`);
  }
  if (databaseUrl.search !== '') {
    // pg lets URL parameters override the host and the TLS settings, including certificate checks.
    problems.push('DATABASE_URL: remove everything from the "?", these settings are made in code');
  }
  if (problems.length > 0) throw new ConfigError(problems);

  const ca = values.DATABASE_CA_CERT;
  return {
    appEnv: values.APP_ENV,
    isLocal,
    logLevel: values.LOG_LEVEL,
    release: values.RELEASE,
    sentryDsn: values.SENTRY_DSN,
    database: {
      url: values.DATABASE_URL,
      tls: LOOPBACK.has(databaseUrl.hostname) ? false : ca === undefined ? {} : { ca },
      poolMax: values.DATABASE_POOL_MAX,
    },
    api: {
      // A laptop on show Wi-Fi should not serve a development API to the room.
      host: values.API_HOST ?? (isLocal ? '127.0.0.1' : '0.0.0.0'),
      port: values.API_PORT,
    },
  };
}
