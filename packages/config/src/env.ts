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
  /**
   * Supabase Auth, exactly as in the "iss" claim of its tokens: https://<project>.supabase.co/auth/v1
   * On a developer's machine it defaults to the server in compose.yaml.
   */
  AUTH_URL: z
    .url({ protocol: /^https?$/ })
    .regex(/^[^?#]*[^/?#]$/, 'remove the slash or the "?" at the end')
    .optional(),
  /** sb_publishable_... Not a secret. */
  AUTH_PUBLISHABLE_KEY: z.string().optional(),
  /**
   * Supabase Storage: https://<project>.supabase.co/storage/v1
   * On a developer's machine it defaults to the server in compose.yaml.
   */
  STORAGE_URL: z
    .url({ protocol: /^https?$/ })
    .regex(/^[^?#]*[^/?#]$/, 'remove the slash or the "?" at the end')
    .optional(),
  /** A secret: it opens every file and every table. sb_secret_... */
  SUPABASE_SECRET_KEY: z.string().optional(),
  /**
   * A secret: sk_test_... or rk_test_... A live key is refused everywhere, until a person allows real
   * payments (AGENTS.md section 2). Without one a developer's machine runs, but nobody can pay.
   */
  STRIPE_SECRET_KEY: z
    .string()
    .regex(/^(sk|rk)_test_/, 'must be a test key (sk_test_... or rk_test_...)')
    .optional(),
  /** A secret: whsec_... It proves that a webhook comes from Stripe. */
  STRIPE_WEBHOOK_SECRET: z.string().startsWith('whsec_').optional(),
  /** The Stripe package reads it by itself. Without it, messages of Stripe get into our log. */
  STRIPE_SUPPRESS_NOTICES: z.literal('true').optional(),
  /** The web app, where people come back to from the pages of Stripe. */
  APP_URL: z
    .url({ protocol: /^https?$/ })
    .regex(/^[^?#]*[^/?#]$/, 'remove the slash or the "?" at the end')
    .optional(),
  /**
   * Whether admins need a second factor, such as a code from an app on their phone (Q18). They read private
   * messages and see who anonymous buyers are. Without this setting it is required when deployed.
   */
  ADMIN_SECOND_FACTOR: z.enum(['required', 'off']).optional(),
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
  auth: { url: string; publishableKey: string };
  storage: { url: string; secretKey: string };
  /** Each can only be missing on a developer's machine and in tests. */
  stripe: { secretKey: string | undefined; webhookSecret: string | undefined };
  /** No slash at the end. */
  appUrl: string;
  adminsNeedSecondFactor: boolean;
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

/** The port of "auth" in compose.yaml. */
const LOCAL_AUTH_URL = 'http://127.0.0.1:54330';
/** The port of "storage" in compose.yaml. */
const LOCAL_STORAGE_URL = 'http://127.0.0.1:54332';
/** Where the web app will run (M8). */
const LOCAL_APP_URL = 'http://127.0.0.1:3001';
/** Public on purpose. Signed with the key in compose.yaml, so it only opens the local server. */
const LOCAL_SECRET_KEY =
  'eyJhbGciOiJFUzI1NiIsImtpZCI6ImxvY2FsLWRldmVsb3BtZW50LW9ubHkifQ.eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoibG9jYWwtZGV2ZWxvcG1lbnQtb25seSIsImlhdCI6MTc5ODIxNDkyNywiZXhwIjo0MTAyNDQ0ODAwfQ.rMv1nH6ZsTKaCQSFYIsqM5jlvFMaYMpt6b6RHqDA4awNKVbF5AmRCHcBaWBaFdRy-mWFSN-ggP60eFdRgTCEwA';

function isRemoteHttps(value: string): boolean {
  const url = new URL(value);
  return url.protocol === 'https:' && !LOOPBACK.has(url.hostname);
}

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
  const authUrl = values.AUTH_URL ?? (isLocal ? LOCAL_AUTH_URL : undefined);
  if (authUrl === undefined) {
    problems.push(`AUTH_URL: required when APP_ENV is ${values.APP_ENV}`);
  } else if (!isLocal && !isRemoteHttps(authUrl)) {
    // The signing key of the local server is in compose.yaml, so anyone can make tokens for it.
    problems.push('AUTH_URL: must be the https address of a Supabase project');
  }
  if (!isLocal && values.AUTH_PUBLISHABLE_KEY === undefined) {
    problems.push(`AUTH_PUBLISHABLE_KEY: required when APP_ENV is ${values.APP_ENV}`);
  }
  const storageUrl = values.STORAGE_URL ?? (isLocal ? LOCAL_STORAGE_URL : undefined);
  if (storageUrl === undefined) {
    problems.push(`STORAGE_URL: required when APP_ENV is ${values.APP_ENV}`);
  } else if (!isLocal && !isRemoteHttps(storageUrl)) {
    problems.push('STORAGE_URL: must be the https address of a Supabase project');
  }
  const secretKey = values.SUPABASE_SECRET_KEY ?? (isLocal ? LOCAL_SECRET_KEY : '');
  if (!isLocal && !secretKey.startsWith('sb_secret_')) {
    // This also keeps the public key of the local server out.
    problems.push('SUPABASE_SECRET_KEY: must be a secret key of the project (sb_secret_...)');
  }
  if (!isLocal) {
    for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] as const) {
      if (values[name] === undefined) {
        problems.push(`${name}: required when APP_ENV is ${values.APP_ENV}`);
      }
    }
    if (values.STRIPE_SUPPRESS_NOTICES === undefined) {
      problems.push('STRIPE_SUPPRESS_NOTICES: must be true');
    }
  }
  const appUrl = values.APP_URL ?? (isLocal ? LOCAL_APP_URL : undefined);
  if (appUrl === undefined) {
    problems.push(`APP_URL: required when APP_ENV is ${values.APP_ENV}`);
  } else if (!isLocal && !isRemoteHttps(appUrl)) {
    problems.push('APP_URL: must be the https address of the web app');
  }
  if (values.APP_ENV === 'production' && values.ADMIN_SECOND_FACTOR === 'off') {
    problems.push('ADMIN_SECOND_FACTOR: cannot be off in production');
  }
  if (
    authUrl === undefined ||
    storageUrl === undefined ||
    appUrl === undefined ||
    problems.length > 0
  ) {
    throw new ConfigError(problems);
  }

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
    auth: { url: authUrl, publishableKey: values.AUTH_PUBLISHABLE_KEY ?? '' },
    storage: { url: storageUrl, secretKey },
    stripe: { secretKey: values.STRIPE_SECRET_KEY, webhookSecret: values.STRIPE_WEBHOOK_SECRET },
    appUrl,
    adminsNeedSecondFactor:
      (values.ADMIN_SECOND_FACTOR ?? (isLocal ? 'off' : 'required')) === 'required',
    api: {
      // A laptop on show Wi-Fi should not serve a development API to the room.
      host: values.API_HOST ?? (isLocal ? '127.0.0.1' : '0.0.0.0'),
      port: values.API_PORT,
    },
  };
}

/**
 * Stripe is in test mode, and production must not pretend otherwise. Real payments need a person (Q12).
 * Call it before exitOnFatalError(), which would leave out the message.
 */
export function refuseProduction({ appEnv }: Pick<AppConfig, 'appEnv'>): void {
  if (appEnv === 'production') {
    throw new Error('Production has to wait until a person allows real payments');
  }
}
