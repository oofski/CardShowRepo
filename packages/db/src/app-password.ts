import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import type { DatabaseConfig } from '@app/config';
import { Client } from 'pg';

type Address = Pick<DatabaseConfig, 'url' | 'tls'>;

const APP = 'app_service';
const NOBODY_ANSWERS = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  // The address is one of IPv6, and this computer has none. That is the "Direct connection" of Supabase.
  'ENETUNREACH',
  'EADDRNOTAVAIL',
  'EAFNOSUPPORT',
  '3D000', // the server has no database of this name
]);

/**
 * Why nobody got in:
 * - password: the user has none, or another one
 * - address: there is no database
 * - locked: after a few wrong passwords the pooler of Supabase lets nobody in for up to two minutes, also with the right one
 */
export type Refusal = 'password' | 'address' | 'locked';

/** undefined: it was something else. */
export function refusalOf(error: unknown): Refusal | undefined {
  if (!(error instanceof Error)) return undefined;
  const { message } = error;
  const code = 'code' in error ? String(error.code) : '';
  // The pooler gives all of its own answers the code XX000, so only the text tells them apart.
  if (/^\(ECIRCUITBREAKER\)|Circuit breaker open/.test(message)) return 'locked';
  if (/^28(?:000|P01)$/.test(code) || message.startsWith('(EAUTHQUERY)')) return 'password';
  if (NOBODY_ANSWERS.has(code) || /^\(ENOTFOUND\)|Tenant or user not found/.test(message)) {
    return 'address';
  }
  return message === 'timeout expired' ? 'address' : undefined; // pg gives it no code
}

/** How long to go on trying, and how often. */
export interface Patience {
  forMs: number;
  everyMs: number;
  /** Before each wait. */
  onWait: () => void;
}

/**
 * What Postgres keeps in place of a password (RFC 5802). Supabase writes each change of a user into its log, and there
 * this gives nothing away.
 */
function hashOf(password: string): string {
  const [salt, rounds] = [randomBytes(16), 4_096];
  const salted = pbkdf2Sync(password, salt, rounds, 32, 'sha256');
  const keyOf = (name: string) => createHmac('sha256', salted).update(name).digest();
  const stored = createHash('sha256').update(keyOf('Client Key')).digest('base64');
  const server = keyOf('Server Key').toString('base64');
  return `SCRAM-SHA-256$${rounds}:${salt.toString('base64')}$${stored}:${server}`;
}

async function connect({ url, tls }: Address): Promise<Client> {
  const client = new Client({
    connectionString: url,
    ssl: tls,
    application_name: 'set-up',
    connectionTimeoutMillis: 10_000,
  });
  client.on('error', () => {}); // without a listener this would end the process, and the next query fails too
  await client.connect();
  return client;
}

/** Signs in and out again. Tries once more after an answer that can change by itself. Throws every other error. */
async function trySignIn(
  address: Address,
  canChange: readonly Refusal[],
  { forMs, everyMs, onWait }: Patience,
): Promise<Refusal | undefined> {
  const end = Date.now() + forMs;
  for (;;) {
    try {
      await (await connect(address)).end();
      return undefined;
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal === undefined) throw error;
      if (!canChange.includes(refusal) || Date.now() > end) return refusal;
    }
    onWait();
    await setTimeout(everyMs);
  }
}

/** What is wrong with the two addresses, in words for the person who has typed them. Never what is in them. */
export function findAddressProblem(owner: string, app: string): string | undefined {
  const [first, second] = [new URL(owner), new URL(app)];
  // Behind the pooler of Supabase the name of the project stands behind the user.
  const [name, project = ''] = second.username.split(/(?=\.)/);
  if (name !== APP) return `DATABASE_URL: the user has to be ${APP}`;
  const isSamePlace = first.host === second.host && first.pathname === second.pathname;
  if (first.username !== `postgres${project}` || !isSamePlace) {
    return 'MIGRATE_DATABASE_URL: has to be the same address as DATABASE_URL, with the user postgres';
  }
  // Everybody on the internet can try one.
  if (!/^[A-Za-z0-9]{24,}$/.test(second.password)) {
    return 'DATABASE_URL: the password has to be at least 24 letters and digits';
  }
  return undefined;
}

/** Why nobody can sign in as the owner. undefined: somebody can. Waits while the pooler is locked. */
export function findOwnerProblem(owner: Address, patience: Patience): Promise<Refusal | undefined> {
  return trySignIn(owner, ['locked'], patience);
}

/**
 * Gives the user of the API and the worker the password that stands in their address, unless it has it already. Says why
 * it still cannot sign in, if so.
 * backup/app-password.sh does the same with psql, for a host without this program.
 */
export async function giveAppPassword(
  owner: Address,
  app: Address,
  patience: Patience,
): Promise<'given' | 'kept' | Refusal> {
  if ((await trySignIn(app, ['locked'], patience)) === undefined) return 'kept';
  const client = await connect(owner);
  try {
    const hash = client.escapeLiteral(hashOf(new URL(app.url).password));
    await client.query(`alter role ${APP} login password ${hash}`);
    // A connection keeps the password with which it began.
    await client.query(
      'select pg_terminate_backend(pid) from pg_stat_activity where usename = $1',
      [APP],
    );
  } finally {
    await client.end();
  }
  // The pooler can go on with the former password for some seconds.
  return (await trySignIn(app, ['password', 'locked'], patience)) ?? 'given';
}
