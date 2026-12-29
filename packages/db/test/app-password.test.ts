import { createServer, type AddressInfo } from 'node:net';

import { Client, DatabaseError } from 'pg';
import { expect, it } from 'vitest';

import { findAddressProblem, refusalOf } from '../src/index.ts';

// That the password works is tried in test/check-render.ts, on a server of its own: a user belongs to all databases of a
// server, and here the other tests would share it.

const PASSWORD = 'a1'.repeat(12);
const HOST = 'pooler.example.com:5432/postgres';
const owner = `postgres://postgres.abcd:HIDDEN@${HOST}`;

it.each([
  ['behind the pooler', owner, `postgres://app_service.abcd:${PASSWORD}@${HOST}`],
  ['directly', `postgres://postgres:HIDDEN@${HOST}`, `postgres://app_service:${PASSWORD}@${HOST}`],
])('two addresses that fit are taken: %s', (_how, first, second) => {
  expect(findAddressProblem(first, second)).toBeUndefined();
});

it.each([
  ['the owner', `postgres://postgres.abcd:${PASSWORD}@${HOST}`, 'the user has to be app_service'],
  ['somebody like it', `postgres://app_service2:${PASSWORD}@${HOST}`, 'the user has to be'],
  ['another project', `postgres://app_service.other:${PASSWORD}@${HOST}`, 'the same address'],
  [
    'another host',
    `postgres://app_service.abcd:${PASSWORD}@example.org:5432/x`,
    'the same address',
  ],
  [
    'another database',
    `postgres://app_service.abcd:${PASSWORD}@pooler.example.com:5432/x`,
    'the same address',
  ],
  ['a short password', `postgres://app_service.abcd:HIDDEN@${HOST}`, 'at least 24 letters'],
  ['no password', `postgres://app_service.abcd@${HOST}`, 'at least 24 letters'],
  [
    'signs that an address writes in another way',
    `postgres://app_service.abcd:HIDDEN%23${PASSWORD}@${HOST}`,
    'at least 24 letters',
  ],
])('says what is wrong, and never what is in it: %s', (_what, app, words) => {
  const problem = findAddressProblem(owner, app);
  expect(problem).toContain(words);
  expect(problem).not.toMatch(/HIDDEN|a1a1/);
});

// Written down from Supavisor 2.10.6, the pooler of Supabase. The last one of each kind is from the pages of Supabase.
it.each([
  ['28P01', 'password authentication failed for user "postgres"', 'password'],
  ['XX000', '(EAUTHQUERY) user not found in the database', 'password'],
  ['XX000', '(EAUTHQUERY) unsupported or invalid secret format', 'password'],
  ['XX000', '(ENOTFOUND) tenant/user postgres.abcd not found', 'address'],
  ['XX000', 'Tenant or user not found', 'address'],
  ['3D000', 'database "x" does not exist', 'address'],
  [
    'XX000',
    '(ECIRCUITBREAKER) failed to retrieve database credentials after multiple attempts, new connections are temporarily blocked',
    'locked',
  ],
  [
    'XX000',
    '(ECIRCUITBREAKER) too many authentication failures, new connections are temporarily blocked',
    'locked',
  ],
  ['XX000', 'Circuit breaker open', 'locked'],
  ['XX000', '(EMAXCONNSESSION) max clients reached in session mode', undefined],
  ['25006', 'cannot execute CREATE TABLE in a read-only transaction', undefined],
])('knows why nobody got in: %s %s', (code, message, why) => {
  const error = Object.assign(new DatabaseError(message, 0, 'error'), { code });
  expect(refusalOf(error)).toBe(why);
});

it.each([
  ['nobody is there', '127.0.0.1:1'],
  ['there is no such name', 'nobody.invalid:5432'],
])('takes it for a wrong address when %s', async (_why, host) => {
  const client = new Client({ connectionString: `postgres://postgres:x@${host}/x` });
  expect(refusalOf(await client.connect().catch((error: unknown) => error))).toBe('address');
});

it('takes it for a wrong address when nobody says a word', async () => {
  const silent = createServer(() => {});
  await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
  const { port } = silent.address() as AddressInfo;
  const client = new Client({ host: '127.0.0.1', port, connectionTimeoutMillis: 100 });
  expect(refusalOf(await client.connect().catch((error: unknown) => error))).toBe('address');
  silent.close();
});
