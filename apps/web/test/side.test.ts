import { afterEach, expect, test, vi } from 'vitest';

import { forgetOthers, readOwn } from '../src/kept.ts';
import { chooseSide } from '../src/person.tsx';
import { findScreen } from '../src/screens.ts';
import { afterSignUp, firstPage, menuOf, type Side, sideOf, startOf, toKeep } from '../src/side.ts';
import { pretendBrowser } from './browser.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

test('with a shop somebody is a seller at first, and without one a buyer', () => {
  expect(sideOf(false)).toBe('buyer');
  expect(sideOf(true)).toBe('seller');
  for (const chosen of ['buyer', 'seller'] as const) {
    for (const hasShop of [false, true]) expect(sideOf(hasShop, chosen)).toBe(chosen);
  }
});

test('what somebody chooses stays, and whoever then opens a shop is a seller', () => {
  for (const side of ['buyer', 'seller'] as const) {
    for (const hasShop of [false, true]) {
      expect(sideOf(hasShop, toKeep(side, hasShop))).toBe(side);
    }
    expect(sideOf(true, toKeep(side, false))).toBe('seller');
  }
});

test('the choice belongs to one person, and goes when they sign out', () => {
  const kept = pretendBrowser({ session: '{"userId":"sam"}', 'u:kim:side': '"seller"' });
  expect(readOwn('side')).toBeUndefined();
  chooseSide('buyer', true);
  expect(kept['u:sam:side']).toBe('"buyer"');
  chooseSide('seller', true);
  expect(kept['u:sam:side']).toBeUndefined();
  chooseSide('seller', false);
  expect(kept['u:sam:side']).toBe('"seller"');
  forgetOthers('kim');
  expect(kept).toEqual({ session: '{"userId":"sam"}', 'u:kim:side': '"seller"' });
});

test.each<[string, Parameters<typeof menuOf>, string]>([
  ['a stranger', [], 'Home, Cards, Booths, Sell, Watching'],
  ['a buyer', ['buyer'], 'Home, Cards, Booths, Watching, Collection'],
  [
    'a buyer with a shop',
    ['buyer', { hasShop: true }],
    'Home, Cards, Booths, Watching, Collection',
  ],
  ['a seller', ['seller', { hasShop: true }], 'Home, Inventory, Booths, Deals, Cards'],
  ['a seller without a shop', ['seller'], 'Sell, Deals, Booths, Watching, Cards'],
])('the menu of %s has five entries, and one more for an admin', (_who, [side, more], entries) => {
  const labels = (isAdmin: boolean, isPhone = false) =>
    menuOf(side, { ...more, isAdmin })
      .filter(({ only }) => !isPhone || only === undefined)
      .map(({ label }) => label)
      .join(', ');
  // A phone has room for five. A computer also has the deals of whoever buys, and the collection of whoever sells.
  const all = {
    stranger: entries,
    buyer: entries.replace('Watching', 'Watching, Deals'),
    seller: `${entries}, Collection`,
  }[side ?? 'stranger'];
  expect(labels(false, true)).toBe(entries);
  expect(labels(true, true)).toBe(entries);
  expect(labels(false)).toBe(all);
  expect(labels(true)).toBe(`${all}, Dashboard`);
});

test('each entry is marked on its own page, and each side begins at one of its entries', () => {
  for (const side of ['buyer', 'seller'] as const) {
    for (const hasShop of [false, true]) {
      const menu = menuOf(side, { hasShop, isAdmin: true });
      for (const { tab, href } of menu) expect(findScreen(href)?.screen.tab).toBe(tab);
      expect(menu.map(({ href }) => href)).toContain(firstPage(side, hasShop));
    }
  }
});

test.each<[string, Side | undefined, string]>([
  ['/home', 'buyer', '/home'],
  ['/cards', 'buyer', '/home'],
  ['/account', 'buyer', '/home'], // the person at the top of a page
  ['/items/a', 'buyer', '/items/a'],
  ['/cards', 'seller', '/sell'],
  ['/account', 'seller', '/sell'],
  ['/home', 'seller', '/sell'],
  ['/items/a', 'seller', '/items/a'],
  ['/cards?q=vale', 'seller', '/cards?q=vale'],
  ['/cards', undefined, '/cards'],
])('after the sign-up on the way to %j a %s goes to %j', (next, side, path) => {
  expect(afterSignUp(next, side, false)).toBe(path);
});

test.each<[string, Side | undefined, string]>([
  ['/cards', 'buyer', '/home'],
  ['/home', 'buyer', '/home'],
  ['/cards', 'seller', '/home'],
  ['/home', 'seller', '/home'],
  ['/items/a', 'seller', '/items/a'],
  ['/cards', undefined, '/cards'],
  ['/home', undefined, '/home'],
  ['/cards?q=vale', 'buyer', '/cards?q=vale'],
  ['/items/a', 'buyer', '/items/a'],
])('the app that opens at %j begins for a %s at %j', (path, side, begins) => {
  expect(startOf(path, side, true)).toBe(begins);
});

test('whoever sells and has no shop yet begins as before, and never on a page about a shop', () => {
  expect(startOf('/cards', 'seller', false)).toBe('/cards');
  expect(startOf('/home', 'seller', false)).toBe('/sell');
  expect(firstPage('seller', false)).toBe('/sell');
});
