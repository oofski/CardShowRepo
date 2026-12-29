import { afterEach, expect, test, vi } from 'vitest';

import { forgetOthers, readOwn } from '../src/kept.ts';
import { chooseSide } from '../src/person.tsx';
import { findScreen } from '../src/screens.ts';
import { afterSignUp, firstPage, menuOf, type Side, sideOf, toKeep } from '../src/side.ts';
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
  ['a stranger', [], 'Cards, Booths, Sell, Watching, Deals'],
  ['a buyer', ['buyer'], 'Cards, Booths, Watching, Deals, Sell'],
  ['a buyer with a shop', ['buyer', { hasShop: true }], 'Cards, Booths, Watching, Deals, Sell'],
  ['a seller', ['seller', { hasShop: true }], 'Sell, Inventory, Tables, Deals, Cards'],
  ['a seller without a shop', ['seller'], 'Sell, Deals, Booths, Watching, Cards'],
])('the menu of %s has five entries, and one more for an admin', (_who, [side, more], entries) => {
  const labels = (isAdmin: boolean) =>
    menuOf(side, { ...more, isAdmin })
      .map(({ label }) => label)
      .join(', ');
  expect(labels(false)).toBe(entries);
  expect(labels(true)).toBe(`${entries}, Dashboard`);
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
  ['/cards', 'buyer', '/cards'],
  ['/account', 'buyer', '/account'],
  ['/cards', 'seller', '/sell'],
  ['/account', 'seller', '/sell'], // the person at the top of a page
  ['/items/a', 'seller', '/items/a'],
  ['/cards?q=vale', 'seller', '/cards?q=vale'],
  ['/cards', undefined, '/cards'],
])('after the sign-up on the way to %j a %s goes to %j', (next, side, path) => {
  expect(afterSignUp(next, side, false)).toBe(path);
});
