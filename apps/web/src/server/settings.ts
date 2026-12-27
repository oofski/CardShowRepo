import { z } from 'zod';

/** What the browser may know. Everybody can read it. */
export interface AppSettings {
  appEnv: 'local' | 'test' | 'staging' | 'production';
  appName: string;
  supportEmail: string;
  termsUrl: string | undefined;
  privacyUrl: string | undefined;
  turnstileKey: string | undefined;
  stripeKey: string | undefined;
  sentryDsn: string | undefined;
  apiUrl: string;
  authUrl: string;
  authKey: string;
  storageOrigin: string;
  release: string;
}

const schema = z.object({
  API_URL: z.url({ protocol: /^https?$/ }),
  AUTH_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:54330'),
  AUTH_PUBLISHABLE_KEY: z.string().default(''),
  STORAGE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:54332'),
  RELEASE: z.string().default('local'),
});

let known: AppSettings | undefined;
export function settings(): AppSettings {
  if (known !== undefined) return known;
  const env = schema.parse(process.env);
  known = {
    appEnv: 'local',
    appName: 'Show Floor',
    supportEmail: 'help@example.com',
    termsUrl: undefined,
    privacyUrl: undefined,
    turnstileKey: undefined,
    stripeKey: undefined,
    sentryDsn: undefined,
    apiUrl: env.API_URL,
    authUrl: env.AUTH_URL,
    authKey: env.AUTH_PUBLISHABLE_KEY,
    storageOrigin: new URL(env.STORAGE_URL).origin,
    release: env.RELEASE,
  };
  return known;
}

/** Names the variables that are wrong, never their values. */
export function findProblems(): string[] {
  const found = schema.safeParse(process.env);
  return found.success
    ? []
    : found.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}
