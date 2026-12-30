import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

import { Client } from 'pg';
import { afterEach, beforeEach, expect, inject, it } from 'vitest';

import { createPool, createSchemaCheck } from '../src/index.ts';
import { createEmptyTestDatabase, type TestDatabase } from '../src/testing.ts';

// The migration as a person runs it, with a test world (D73). The second half of R10: a deploy does not wait for it.

const script = fileURLToPath(new URL('../scripts/migrate.ts', import.meta.url));
let real: TestDatabase;
/** The name for the test world. Nobody has made it yet. */
let name: string;
beforeEach(async () => {
  real = await createEmptyTestDatabase(inject('databaseServerUrl'));
  name = `test_${randomBytes(8).toString('hex')}`;
});
afterEach(async () => {
  await real.query(`drop database if exists ${name} with (force)`);
  await real.drop();
});

async function migrate(more: Record<string, string> = {}) {
  const env = {
    PATH: process.env['PATH'],
    APP_ENV: 'local',
    DATABASE_URL: real.owner.url,
    TESTING_DATABASE: name,
    ...more,
  };
  const running = spawn(process.execPath, [script], { env });
  let output = '';
  for (const stream of [running.stdout, running.stderr]) {
    stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
  }
  const [code] = (await once(running, 'close')) as [number | null];
  return { code, output };
}
const WELL = { code: 0, output: '' };

const addressOf = (database: string) => {
  const url = new URL(real.owner.url);
  url.pathname = `/${database}`;
  return url.href;
};
/** Asks the database of the test world, as the owner. */
async function ask(text: string) {
  const client = new Client({ connectionString: addressOf(name) });
  await client.connect();
  try {
    return (await client.query<Record<string, unknown>>(text)).rows;
  } finally {
    await client.end();
  }
}
async function isMigrated(url: string): Promise<boolean> {
  const config = { url, tls: false, poolMax: 1 } as const;
  const pool = createPool(config, { applicationName: 'test', onConnectionError: () => {} });
  try {
    return await createSchemaCheck(pool)();
  } finally {
    await pool.end();
  }
}
const isThere = async () =>
  (await real.query('select from pg_database where datname = $1', [name])).length === 1;
/** What makes the first migration fail. */
const IN_THE_WAY = 'create schema app; create table app.users (id int)';

it('makes the database of the test world, and keeps what is in it the next time', async () => {
  expect(await migrate()).toEqual(WELL);
  expect([await isMigrated(real.owner.url), await isMigrated(addressOf(name))]).toEqual([
    true,
    true,
  ]);
  await ask(`insert into app.waitlist (email, sells, buys, runs_shows)
    values ('kept@example.com', true, false, false)`);
  expect(await migrate()).toEqual(WELL);
  expect(await ask('select email from app.waitlist')).toEqual([{ email: 'kept@example.com' }]);
  expect(await real.query('select email from app.waitlist')).toEqual([]);
});

it('is happy with an empty database that is there already', async () => {
  await real.query(`create database ${name} template template0`);
  expect(await migrate()).toEqual(WELL);
  expect(await isMigrated(addressOf(name))).toBe(true);
});

it('can be started twice at the same moment', async () => {
  expect(await Promise.all([migrate(), migrate()])).toEqual([WELL, WELL]);
  expect(await isMigrated(addressOf(name))).toBe(true);
});

it('makes nothing without the setting', async () => {
  expect(await migrate({ TESTING_DATABASE: '' })).toEqual(WELL);
  expect([await isMigrated(real.owner.url), await isThere()]).toEqual([true, false]);
});

it('says plainly that only the test world is not done, and ends with 0', async () => {
  await real.query(`create database ${name} template template0`);
  await ask(IN_THE_WAY);
  const { code, output } = await migrate();
  expect(code).toBe(0);
  expect(output.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(output)).toMatchObject({
    level: 50, // an error
    msg: 'The real tables are done. Only the test world is not, so nobody can test at the moment',
    err: { causes: [{ code: '42P06' }] },
  });
  expect(await isMigrated(real.owner.url)).toBe(true);
});

it('does not begin with the test world when the real one fails', async () => {
  for (const command of IN_THE_WAY.split('; ')) await real.query(command);
  expect((await migrate()).code).toBe(1);
  expect(await isThere()).toBe(false);
});
