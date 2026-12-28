import { expect, it } from 'vitest';

import { findAddressProblem } from '../src/index.ts';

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
