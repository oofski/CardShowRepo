import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

import type { DatabaseConfig } from '@app/config';
import { Client, DatabaseError } from 'pg';

type Address = Pick<DatabaseConfig, 'url' | 'tls'>;

const APP = 'app_service';
/** What Postgres and the pooler of Supabase answer to a user without a password, or with another one. */
const REFUSED = new Set(['28P01', '28000', 'XX000']);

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

async function canSignIn(app: Address): Promise<boolean> {
  try {
    await (await connect(app)).end();
    return true;
  } catch (error) {
    if (error instanceof DatabaseError && REFUSED.has(error.code ?? '')) return false;
    throw error;
  }
}

/** What is wrong with the two addresses, in words for the person who has typed them. Never what is in them. */
export function findAddressProblem(owner: string, app: string): string | undefined {
  const [first, second] = [new URL(owner), new URL(app)];
  // Behind the pooler of Supabase the name of the project stands behind the user.
  const [name, project = ''] = second.username.split(/(?=\.)/);
  if (name !== APP) return `DATABASE_URL: the user has to be ${APP}`;
  if (first.username !== `postgres${project}` || first.host !== second.host) {
    return 'MIGRATE_DATABASE_URL: has to be the same address as DATABASE_URL, with the user postgres';
  }
  // Everybody on the internet can try one.
  if (!/^[A-Za-z0-9]{24,}$/.test(second.password)) {
    return 'DATABASE_URL: the password has to be at least 24 letters and digits';
  }
  return undefined;
}

/**
 * Why nobody can sign in as the owner, in words for the person who has typed the address. undefined: somebody can. Other
 * errors are thrown.
 */
export async function findOwnerProblem(owner: Address): Promise<string | undefined> {
  try {
    await (await connect(owner)).end();
    return undefined;
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    if (code === '28P01') return 'MIGRATE_DATABASE_URL: the password is not that of the database';
    // The last one: the pooler of Supabase knows no such project.
    if (['ENOTFOUND', 'ECONNREFUSED', 'XX000'].includes(code)) {
      return 'MIGRATE_DATABASE_URL: there is no database at this address';
    }
    throw error;
  }
}

/**
 * Gives the user of the API and the worker the password that stands in their address, unless it has it already.
 * backup/app-password.sh does the same with psql, for a host without this program.
 */
export async function giveAppPassword(owner: Address, app: Address): Promise<'given' | 'kept'> {
  if (await canSignIn(app)) return 'kept';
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
  if (!(await canSignIn(app))) throw new Error('app_service cannot sign in with its new password');
  return 'given';
}
