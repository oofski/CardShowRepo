import { z } from 'zod';

import { type Legal, legalFolder, readLegal } from './legal.ts';

/** What the browser gets with the page. Everybody can read it. */
export interface AppSettings {
  appEnv: 'local' | 'test' | 'staging' | 'production';
  /** The version that is running, such as a git commit. */
  release: string;
  appName: string;
  /** The hosts that we had before. The signs that hang at a booth still name them. */
  formerHosts: string[];
  /** No slash at the end, as for the next one. The API can have the same address as the app. */
  apiUrl: string;
  authUrl: string;
  /** Empty on a developer's machine. */
  authKey: string;
  storageOrigin: string;
  sentryDsn: string | undefined;
  /** Whom people write to for help. */
  supportEmail: string;
  /** The days from which our texts hold, the oldest first (src/legal.ts). Empty until a lawyer has written one. */
  terms: string[];
  privacy: string[];
  /** false: a test version that sends nothing. People sign in with test numbers, and the code of each is always the same. */
  hasMailCodes: boolean;
  /** Sets off the check against bots at the sign-in (Q77). */
  turnstileKey: string | undefined;
  stripeKey: string | undefined;
  /** Whether /portal offers Microsoft. */
  hasMicrosoft: boolean;
}

type Env = Record<string, string | undefined>;

const address = z
  .url({ protocol: /^https?$/ })
  .regex(/^[^?#]*[^/?#]$/, 'remove the slash or the "?" at the end');

const schema = z.object({
  /** Has no default: a deployment that forgets it must not run with developer settings. */
  APP_ENV: z.enum(['local', 'test', 'staging', 'production']),
  RELEASE: z.string().optional(),
  /** Render builds the image itself, without a RELEASE, and says here which commit it was. */
  RENDER_GIT_COMMIT: z.string().optional(),
  APP_NAME: z.string().max(30, 'at most 30 characters').default('Dealt Cards'),
  API_URL: address.optional(),
  AUTH_URL: address.optional(),
  /** Checked, because the secret key looks alike, and here everybody would get it. */
  AUTH_PUBLISHABLE_KEY: z
    .string()
    .startsWith('sb_publishable_', 'must be the publishable key (sb_publishable_...)')
    .optional(),
  STORAGE_URL: address.optional(),
  SENTRY_DSN: z
    .string()
    .regex(/^https?:\/\/\w+@[\w.-]+(:\d+)?\/(.*\/)?\d+$/, 'not a Sentry DSN')
    .optional(),
  SUPPORT_EMAIL: z.email().optional(),
  /** Where people find us, and the same value as for the API. Never taken from a request: anybody can write one. */
  APP_URL: address.optional(),
  /** Addresses that we had before, with a space between them. They lead to APP_URL, because printed codes keep them. */
  FORMER_APP_URLS: z
    .string()
    .transform((text) => text.split(/[\s,]+/).filter((one) => one !== ''))
    .pipe(z.array(address))
    .default([]),
  /** off = every page asks search engines to leave it out. They may still read it, or they would never learn of that. */
  SEARCH_ENGINES: z.enum(['on', 'off']).default('off'),
  /**
   * coming-soon = the website asks people to leave their address, and leads nobody into the app. Whoever tests the app and
   * knows where it is can use all of it.
   */
  WEBSITE: z.enum(['coming-soon', 'open']).default('coming-soon'),
  /** off = the sign-in takes only phone numbers. For a test version without a service for mails. */
  MAIL_CODES: z.enum(['on', 'off']).default('on'),
  /**
   * on = our team signs in with Microsoft at /portal. Only when it is switched on at Supabase too, or the button leads to
   * a mistake. Who gets which rights is not for this server to say: TEAM_EMAIL_DOMAIN of the API.
   */
  MICROSOFT_SIGN_IN: z.enum(['on', 'off']).default('off'),
  TURNSTILE_SITE_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z
    .string()
    .startsWith('pk_test_', 'must be a publishable test key (pk_test_...)')
    .optional(),
  /** off = every phone forgets the files of the app and loads each page from us. For a version that is broken. */
  SERVICE_WORKER: z.enum(['on', 'off']).default('on'),
});

/** They open everything. This server faces everybody and has no use for them. */
const SECRETS = [
  'DATABASE_URL',
  'MIGRATE_DATABASE_URL',
  'SUPABASE_SECRET_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'PUSH_PRIVATE_KEY',
];

const NEEDED_WHEN_DEPLOYED = [
  'API_URL',
  'AUTH_URL',
  'AUTH_PUBLISHABLE_KEY',
  'STORAGE_URL',
  'SUPPORT_EMAIL',
  'APP_URL',
] as const;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function isRemoteHttps(value: string): boolean {
  const url = new URL(value);
  return url.protocol === 'https:' && !LOOPBACK.has(url.hostname);
}

export interface WebConfig {
  settings: AppSettings;
  isDeployed: boolean;
  hasServiceWorker: boolean;
  /** Only for what the web server writes. A change is no new version of the app. No slash at the end of the address. */
  site: { appUrl: string; isInSearch: boolean; isOpen: boolean; formerHosts: string[] };
}

/** Names the variables that are wrong, never their values. */
export function readSettings(env: Env, legal: Legal): WebConfig | { problems: string[] } {
  // An empty value in a file or a hosting dashboard means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const problems = SECRETS.filter((name) => present[name] !== undefined).map(
    (name) => `${name}: remove it, the web app must not know it`,
  );
  const parsed = schema.safeParse(present);
  if (!parsed.success) {
    for (const { path, message } of parsed.error.issues) {
      const name = String(path[0]);
      problems.push(`${name}: ${present[name] === undefined ? 'required' : message}`);
    }
    return { problems };
  }

  const values = parsed.data;
  const isDeployed = values.APP_ENV === 'staging' || values.APP_ENV === 'production';
  if (isDeployed) {
    for (const name of NEEDED_WHEN_DEPLOYED) {
      if (values[name] === undefined) {
        problems.push(`${name}: required when APP_ENV is ${values.APP_ENV}`);
      }
    }
    if (values.APP_ENV === 'production' && values.SENTRY_DSN === undefined) {
      problems.push('SENTRY_DSN: required in production');
    }
    for (const name of ['API_URL', 'AUTH_URL', 'STORAGE_URL', 'SENTRY_DSN', 'APP_URL'] as const) {
      const value = values[name];
      if (value !== undefined && !isRemoteHttps(value)) {
        problems.push(`${name}: must be an https address that phones can reach`);
      }
    }
  }
  const formerHosts = values.FORMER_APP_URLS.map((one) => new URL(one).host);
  if (values.APP_URL !== undefined && formerHosts.includes(new URL(values.APP_URL).host)) {
    problems.push('FORMER_APP_URLS: must not have the present address');
  }
  if (values.APP_ENV === 'production' && values.STRIPE_PUBLISHABLE_KEY !== undefined) {
    // As for the API: Stripe is in test mode, and production must not pretend otherwise.
    problems.push('STRIPE_PUBLISHABLE_KEY: remove it, production takes no payments yet');
  }
  if (values.APP_ENV === 'production' && values.MAIL_CODES === 'off') {
    problems.push('MAIL_CODES: remove it, real people sign in with a code that they get by mail');
  }
  if (problems.length > 0) return { problems };

  return {
    isDeployed,
    hasServiceWorker: values.SERVICE_WORKER === 'on',
    site: {
      appUrl: new URL(values.APP_URL ?? 'http://127.0.0.1:3001').origin,
      isInSearch: values.SEARCH_ENGINES === 'on',
      isOpen: values.WEBSITE === 'open',
      formerHosts,
    },
    settings: {
      appEnv: values.APP_ENV,
      release: values.RELEASE ?? values.RENDER_GIT_COMMIT ?? 'local',
      appName: values.APP_NAME,
      formerHosts,
      // The defaults are the ports of `npm run dev`.
      apiUrl: values.API_URL ?? 'http://127.0.0.1:3000',
      authUrl: values.AUTH_URL ?? 'http://127.0.0.1:54330',
      authKey: values.AUTH_PUBLISHABLE_KEY ?? '',
      storageOrigin: new URL(values.STORAGE_URL ?? 'http://127.0.0.1:54332').origin,
      sentryDsn: values.SENTRY_DSN,
      supportEmail: values.SUPPORT_EMAIL ?? 'help@example.com',
      ...legal,
      hasMailCodes: values.MAIL_CODES === 'on',
      turnstileKey: values.TURNSTILE_SITE_KEY,
      stripeKey: values.STRIPE_PUBLISHABLE_KEY,
      hasMicrosoft: values.MICROSOFT_SIGN_IN === 'on',
    },
  };
}

/** Of this server: its settings and the texts next to it. */
export function readConfig(): WebConfig | { problems: string[] } {
  const legal = readLegal(legalFolder());
  const read = readSettings(process.env, 'problems' in legal ? { terms: [], privacy: [] } : legal);
  const problems = [legal, read].flatMap((one) => ('problems' in one ? one.problems : []));
  return 'problems' in read || problems.length > 0 ? { problems } : read;
}

let known: WebConfig | undefined;
/** start.ts has looked at it before the first request. */
export function webConfig(): WebConfig {
  if (known === undefined) {
    const read = readConfig();
    if ('problems' in read) throw new Error(read.problems.join(', '));
    known = read;
  }
  return known;
}
