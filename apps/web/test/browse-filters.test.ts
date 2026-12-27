import { expect, test } from 'vitest';

import { addressWith, countHidden, countText, readFilters } from '../src/screens/browse/filters.ts';

const read = (search: string) => readFilters(new URLSearchParams(search));

test('the filters of an address are those of the API, and the same ones give the same address', () => {
  const search =
    'q=marcus+vale&sport=golf&graded=true&minPriceCents=5000&maxYear=2024&showId=s&sort=newest';
  expect(read(search)).toEqual({
    q: 'marcus vale',
    sport: 'golf',
    graded: 'true',
    minPriceCents: 5_000,
    maxYear: 2_024,
    showId: 's',
    sort: 'newest',
  });
  expect(addressWith('/cards', read(search))).toBe(`/cards?${search}`);
  // Another order is the same search, so it must not be asked for twice.
  const turned = [...new URLSearchParams(search)].toReversed();
  expect(addressWith('/cards', read(new URLSearchParams(turned).toString()))).toBe(
    `/cards?${search}`,
  );
});

test('what we do not know is passed over, and what is wrong reaches the API as it is', () => {
  expect(read('after=x&limit=9999&utm_source=mail&q=')).toEqual({});
  expect(read('sport=quidditch&minPriceCents=1e3&maxPriceCents=-5&graded=1')).toEqual({
    sport: 'quidditch',
    minPriceCents: '1e3',
    maxPriceCents: '-5',
    graded: '1',
  });
  // Any text comes back as it was, and does not become another filter.
  const odd = `"50% & more" #1 =ä😀 <b>`;
  const address = addressWith('/cards', { q: odd });
  expect(readFilters(new URL(address, 'https://a.example').searchParams)).toEqual({ q: odd });
});

test('an empty filter is none', () => {
  expect(addressWith('/cards', { q: '', sport: undefined })).toBe('/cards');
});

test('the button of the sheet counts what nobody sees elsewhere', () => {
  expect(countHidden({})).toBe(0);
  expect(countHidden({ q: 'a', graded: 'true', rookie: 'true', showId: 's', sort: 'newest' })).toBe(
    0,
  );
  // From and to are one filter.
  expect(countHidden({ sport: 'golf', minPriceCents: 0, maxPriceCents: 500, maxYear: 2_024 })).toBe(
    3,
  );
});

test.each([
  [1, false, '1 card'],
  [0, false, '0 cards'],
  [38, false, '38 cards'],
  [1_000, true, '1,000+ cards'],
])('%i, and more: %s, is written as %s', (count, isMore, text) => {
  expect(countText({ count, isMore })).toBe(text);
});

test('copies are counted in the same way', () => {
  expect(countText({ count: 1, isMore: false }, ['copy', 'copies'])).toBe('1 copy');
  expect(countText({ count: 1_000, isMore: true }, ['copy', 'copies'])).toBe('1,000+ copies');
});
