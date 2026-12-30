import { createECDH, X509Certificate } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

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
  /**
   * A secret that only `npm run db:migrate` reads: the address with the owner of the tables. The API and the
   * worker never get it. They sign in as somebody who cannot change tables or erase the history.
   */
  MIGRATE_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).optional(),
  /**
   * PEM text of the certificate authority that signed the database's certificate. In one line with \n between the
   * lines too, because many hosts only take one line.
   */
  DATABASE_CA_CERT: z
    .string()
    .transform((text) => text.replaceAll('\\n', '\n'))
    .refine(isCertificate, 'not a certificate')
    .optional(),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /**
   * The name of a second database at the same place, such as testing. With it an admin can use the app as a test buyer
   * or a test seller, and nobody real sees any of that (D73). Without it there is no testing mode. Only a name, so that
   * there is no second password, and no other host that somebody can mistype.
   */
  TESTING_DATABASE: z
    .string()
    // Postgres cuts what is longer, and then it would be another one.
    .regex(/^[a-z0-9_]{1,63}$/, 'must be a name of small letters, digits and _, such as testing')
    .refine((name) => !/^(postgres|template[01])$/.test(name), 'must not be one of Postgres itself')
    .optional(),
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
   * on: people can pay, buy plans and get their money. off: nothing of that begins, and offers at the table, holds,
   * booth sales, messages and search go on. With a key, what has begun runs to its end.
   * Production has to say "off", and has no key, until a person allows real payments (Q12).
   */
  PAYMENTS: z.enum(['on', 'off']).optional(),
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
  /**
   * A secret: `npm run push:key` makes one. With it the worker sends news to phones while the app is closed, and
   * without it nothing of that runs. With another one nobody gets news before they have opened the app again.
   * A host that makes up a value of 32 bytes itself writes it in the other spelling of base64.
   */
  PUSH_PRIVATE_KEY: z
    .string()
    .transform((key) => key.replaceAll('+', '-').replaceAll('/', '_').replace(/=$/, ''))
    .refine(isPushKey, 'not a key, make one with npm run push:key')
    .optional(),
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
  /**
   * The domain of our own email addresses, such as example.com. Whoever signs in with Microsoft, has an address there
   * and types the code of a second factor gets the rights of an admin (D72). Without it nobody gets any by their address.
   * No list and no "*": each address below a domain can belong to somebody else.
   */
  TEAM_EMAIL_DOMAIN: z
    .string()
    .regex(/^([a-z\d-]+\.)+[a-z\d-]+$/i, 'must be one domain and nothing else, such as example.com')
    .transform((text) => text.toLowerCase())
    .optional(),
  /**
   * How we learn the address of a caller, which the limits count by. Behind the proxy of a host everybody has the
   * address of the proxy, and a header that anyone can write themselves would switch the limits off. So it has no
   * default when deployed (docs/RUNBOOK.md, "The address of the caller").
   *   socket             nothing stands between us and the caller
   *   forwarded:<list>   x-forwarded-for, as far as these write it: IP ranges, or loopback, linklocal, uniquelocal
   *   header:<name>      a header that the host always writes itself, such as fly-client-ip
   */
  CLIENT_ADDRESS: z.string().transform(readClientAddress).optional(),
  API_HOST: z.string().optional(),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  /** Checked here because the SDK ignores a DSN it cannot read, and then reports nothing. */
  SENTRY_DSN: z
    .string()
    .regex(/^https?:\/\/\w+@[\w.-]+(:\d+)?\/(.*\/)?\d+$/, 'not a Sentry DSN')
    .optional(),
  /** The version that is running, such as a git commit. Shown on error reports. */
  RELEASE: z.string().optional(),
  /** Render builds the image itself, without a RELEASE, and says here which commit it was. */
  RENDER_GIT_COMMIT: z.string().optional(),
});

export type ClientAddress =
  | { from: 'socket' }
  | { from: 'forwarded'; trusted: string[] }
  | { from: 'header'; name: string };

const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);

function readClientAddress(text: string, ctx: z.RefinementCtx): ClientAddress {
  if (text === 'socket') return { from: 'socket' };
  const [kind = '', rest = ''] = text.split(/:(.*)/s);
  if (kind === 'forwarded') {
    const trusted = rest.split(',').map((range) => range.trim());
    if (trusted.every((range) => NAMED_RANGES.has(range) || isRange(range))) {
      return { from: 'forwarded', trusted };
    }
  }
  if (kind === 'header' && /^[a-z0-9-]+$/i.test(rest)) {
    return { from: 'header', name: rest.toLowerCase() };
  }
  ctx.addIssue({
    code: 'custom',
    message: 'must be socket, forwarded:<IP ranges> or header:<name>',
  });
  return z.NEVER;
}

/** One address, or a range such as 10.0.0.0/8. A range of everything would trust everybody. */
function isRange(text: string): boolean {
  const [address = '', size, more] = text.split('/');
  const version = isIP(address);
  if (version === 0 || more !== undefined) return false;
  if (size === undefined) return true;
  if (!/^[1-9]\d*$/.test(size)) return false;
  try {
    new BlockList().addSubnet(address, Number(size), version === 4 ? 'ipv4' : 'ipv6');
    return true;
  } catch {
    return false;
  }
}

function isCertificate(text: string): boolean {
  try {
    return new X509Certificate(text).subject !== '';
  } catch {
    return false;
  }
}

/** 32 bytes as base64url. A few numbers of this size are no keys. */
function isPushKey(text: string): boolean {
  if (!/^[\w-]{43}$/.test(text)) return false;
  try {
    createECDH('prime256v1').setPrivateKey(text, 'base64url');
    return true;
  } catch {
    return false;
  }
}

export type AppEnv = z.infer<typeof envSchema>['APP_ENV'];

export interface DatabaseConfig {
  url: string;
  /** false only for a database on this machine. */
  tls: false | { ca?: string };
  poolMax: number;
  /**
   * The name of the only database that this may be. Each new connection asks where it is, and gives up anywhere else: a
   * pooler that does not look at the name would bring the test world into the real one (D73).
   */
  mustBe?: string;
}

export interface AppConfig {
  appEnv: AppEnv;
  /** True on a developer's machine and in tests, where all data is made up. */
  isLocal: boolean;
  logLevel: string;
  release: string | undefined;
  sentryDsn: string | undefined;
  database: DatabaseConfig;
  /** With the owner of the tables. Only for the migration. */
  migrateDatabase: DatabaseConfig | undefined;
  /** The database of the test world (D73), as the services and as the migration open it. undefined: no testing mode. */
  testWorld: { database: DatabaseConfig; migrateDatabase: DatabaseConfig } | undefined;
  auth: { url: string; publishableKey: string };
  storage: { url: string; secretKey: string };
  /** false: nobody can pay online. */
  payments: { isOn: boolean };
  /** Both are missing without a key. Then nothing can ask Stripe. */
  stripe: { secretKey: string | undefined; webhookSecret: string | undefined };
  /** undefined: news stays in the app. */
  pushPrivateKey: string | undefined;
  /** No slash at the end. */
  appUrl: string;
  adminsNeedSecondFactor: boolean;
  /** Small letters. undefined: nobody gets the rights of an admin by their address. */
  teamEmailDomain: string | undefined;
  clientAddress: ClientAddress;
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

/** The test world must not take the connections of real people (docs/RUNBOOK.md, "Connections"). */
const TEST_WORLD_CONNECTIONS = 2;

/** As Postgres reads an address: without a name it takes that of the user. */
function databaseIn({ pathname, username }: URL): string {
  return decodeURIComponent(pathname.slice(1)) || decodeURIComponent(username);
}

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
  const problems: string[] = [];
  if (values.APP_ENV === 'production' && values.SENTRY_DSN === undefined) {
    problems.push('SENTRY_DSN: required in production');
  }
  for (const name of ['DATABASE_URL', 'MIGRATE_DATABASE_URL'] as const) {
    const url = values[name] === undefined ? undefined : new URL(values[name]);
    if (url === undefined) continue;
    if (url.search !== '') {
      // pg lets URL parameters override the host and the TLS settings, including certificate checks.
      problems.push(`${name}: remove everything from the "?", these settings are made in code`);
    }
    if (!isLocal && url.port === '6543') {
      // It gives each transaction another connection, and our locks belong to a connection.
      problems.push(`${name}: port 6543 breaks migrations and jobs, use 5432`);
    }
    if (values.TESTING_DATABASE !== undefined && databaseIn(url) === values.TESTING_DATABASE) {
      problems.push('TESTING_DATABASE: is the real database, so make another one');
    }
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
  const hasKey = values.STRIPE_SECRET_KEY !== undefined;
  const paymentsOn = (values.PAYMENTS ?? (isLocal && !hasKey ? 'off' : 'on')) === 'on';
  if (values.APP_ENV === 'production') {
    // Stripe is in test mode, and production must not pretend otherwise.
    if (values.PAYMENTS !== 'off') {
      problems.push('PAYMENTS: must be off in production, until a person allows real payments');
    }
    for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] as const) {
      if (values[name] !== undefined) {
        problems.push(`${name}: remove it, production takes no payments yet`);
      }
    }
  } else if (paymentsOn || (!isLocal && (hasKey || values.STRIPE_WEBHOOK_SECRET !== undefined))) {
    if (!hasKey) problems.push('STRIPE_SECRET_KEY: required when PAYMENTS is on');
    if (!isLocal && values.STRIPE_WEBHOOK_SECRET === undefined) {
      problems.push('STRIPE_WEBHOOK_SECRET: required with a key of Stripe');
    }
    if (!isLocal && values.STRIPE_SUPPRESS_NOTICES === undefined) {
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
  const clientAddress = values.CLIENT_ADDRESS ?? (isLocal ? { from: 'socket' } : undefined);
  if (clientAddress === undefined) {
    problems.push(`CLIENT_ADDRESS: required when APP_ENV is ${values.APP_ENV}`);
  }
  if (
    clientAddress === undefined ||
    authUrl === undefined ||
    storageUrl === undefined ||
    appUrl === undefined ||
    problems.length > 0
  ) {
    throw new ConfigError(problems);
  }

  const ca = values.DATABASE_CA_CERT;
  const databaseAt = (url: string): DatabaseConfig => ({
    url,
    tls: LOOPBACK.has(new URL(url).hostname) ? false : ca === undefined ? {} : { ca },
    poolMax: values.DATABASE_POOL_MAX,
  });
  const { TESTING_DATABASE: testing, DATABASE_URL, MIGRATE_DATABASE_URL = DATABASE_URL } = values;
  const inTestWorld = (address: string, mustBe: string): DatabaseConfig => {
    const url = new URL(address);
    url.pathname = `/${mustBe}`;
    return { ...databaseAt(url.href), poolMax: TEST_WORLD_CONNECTIONS, mustBe };
  };
  return {
    appEnv: values.APP_ENV,
    isLocal,
    logLevel: values.LOG_LEVEL,
    release: values.RELEASE ?? values.RENDER_GIT_COMMIT,
    sentryDsn: values.SENTRY_DSN,
    database: databaseAt(values.DATABASE_URL),
    migrateDatabase:
      values.MIGRATE_DATABASE_URL === undefined
        ? undefined
        : databaseAt(values.MIGRATE_DATABASE_URL),
    testWorld:
      testing === undefined
        ? undefined
        : {
            database: inTestWorld(DATABASE_URL, testing),
            migrateDatabase: inTestWorld(MIGRATE_DATABASE_URL, testing),
          },
    auth: { url: authUrl, publishableKey: values.AUTH_PUBLISHABLE_KEY ?? '' },
    storage: { url: storageUrl, secretKey },
    payments: { isOn: paymentsOn },
    stripe: { secretKey: values.STRIPE_SECRET_KEY, webhookSecret: values.STRIPE_WEBHOOK_SECRET },
    pushPrivateKey: values.PUSH_PRIVATE_KEY,
    appUrl,
    adminsNeedSecondFactor:
      (values.ADMIN_SECOND_FACTOR ?? (isLocal ? 'off' : 'required')) === 'required',
    teamEmailDomain: values.TEAM_EMAIL_DOMAIN,
    clientAddress,
    api: {
      // A laptop on show Wi-Fi should not serve a development API to the room.
      host: values.API_HOST ?? (isLocal ? '127.0.0.1' : '0.0.0.0'),
      port: values.API_PORT,
    },
  };
}
