import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { safePath, stepFor } from '../src/auth/steps.ts';
import { admit, type Me, type Who } from '../src/person.tsx';
import { type Audience, findScreen, SCREENS } from '../src/screens.ts';

test('every address opens its own screen', async () => {
  const paths = SCREENS.map(({ path }) => path);
  expect(new Set(paths).size).toBe(paths.length);
  for (const { path } of SCREENS) {
    const found = findScreen(path.replaceAll('{id}', 'some_id-1'));
    expect(found?.screen.path).toBe(path);
    expect(found?.id).toBe(path.includes('{id}') ? 'some_id-1' : '');
  }
  expect(findScreen('/inventory/bids')?.screen.path).toBe('/inventory/bids');
});

test('each screen has a file, and says nothing private in its title', async () => {
  for (const { load, title } of SCREENS) {
    expect((await load()).default).toBeTypeOf('function');
    expect(title).toMatch(/^[A-Z][A-Za-z ]+$/);
  }
});

test.each([
  '/nothing',
  '/items',
  '/items/',
  '/items/a/b',
  '/items/%2e%2e',
  '/cards/',
  '/ITEMS/a',
  '',
])('%j is not here', (path) => {
  expect(findScreen(path)).toBeUndefined();
});

test('the pages to which Stripe sends people back are there', () => {
  const provider = readFileSync(
    new URL('../../../packages/providers/src/stripe.ts', import.meta.url),
    'utf8',
  );
  const back = [...provider.matchAll(/\/seller\/\w+/g)].map(([path]) => path);
  expect(new Set(back)).toEqual(new Set(['/seller/payouts', '/seller/plan']));
  for (const path of back) expect(findScreen(path)?.screen.who).toBe('owner');
});

const me = (more: Partial<Me>): Who => ({
  state: 'account',
  me: { isAdmin: false, sellers: [], ...more } as Me, // admit() reads no more of it
});
const works = (role: 'owner' | 'staff') => me({ sellers: [{ role }] as Me['sellers'] });
const PEOPLE: Record<string, Who> = {
  nobody: { state: 'nobody' },
  loading: { state: 'loading', reload: () => {} },
  'no account': { state: 'no_account' },
  suspended: { state: 'suspended' },
  buyer: me({}),
  staff: works('staff'),
  owner: works('owner'),
  admin: me({ isAdmin: true }),
};
/** In the order of PEOPLE. */
const TABLE: Record<Audience, string> = {
  anyone: 'in, in, in, notices, in, in, in, in',
  stranger: 'in, wait, welcome, notices, next, next, next, next',
  person: 'sign_in, wait, in, notices, next, next, next, next',
  account: 'sign_in, wait, welcome, notices, in, in, in, in',
  suspended: 'sign_in, wait, welcome, in, in, in, in, in',
  shop: 'sign_in, wait, welcome, notices, sell, in, in, sell',
  owner: 'sign_in, wait, welcome, notices, sell, not_here, in, sell',
  admin: 'sign_in, wait, welcome, notices, not_here, not_here, not_here, in',
};
test.each(Object.keys(TABLE) as Audience[])('who may see a screen for: %s', (audience) => {
  const all = Object.values(PEOPLE).map((who) => admit(audience, who));
  expect(all.join(', ')).toBe(TABLE[audience]);
});

test.each([
  ['/deals?tab=pending', '/deals?tab=pending'],
  ['/items/a#b', '/items/a'],
  ['/', '/'],
  [null, '/cards'],
  [undefined, '/cards'],
  ['', '/cards'],
  ['deals', '/cards'],
  ['//evil.example', '/cards'],
  ['///evil.example', '/cards'],
  ['/\\evil.example', '/cards'],
  ['/\t/evil.example', '/cards'],
  ['/\n/evil.example/', '/cards'],
  ['/.//evil.example', '/cards'],
  ['/deals/..//evil.example', '/cards'],
  ['https://evil.example/', '/cards'],
  ['javascript:alert(1)', '/cards'],
  ['/%2f%2fevil.example', '/%2f%2fevil.example'], // a path of ours that does not exist
])('after the sign-in %j leads to %j', (next, path) => {
  expect(safePath(next)).toBe(path);
  expect(new URL(safePath(next), 'https://ours.example').origin).toBe('https://ours.example');
});

test('a step comes back to where it was', () => {
  const step = stepFor('/sign-in', '/cards?q=a b&graded=true');
  expect(safePath(new URL(step, 'https://ours.example').searchParams.get('next'))).toBe(
    '/cards?q=a%20b&graded=true',
  );
});
