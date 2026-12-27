import { expect, test, vi } from 'vitest';

import type { Item, Table } from '../src/offline/copy.ts';
import { asText, entryText } from '../src/screens/stock/entry-text.ts';
import {
  againOf,
  fits,
  type Line,
  linesOf,
  placesOf,
  readFilter,
  search,
} from '../src/screens/stock/stock.ts';
import { addOf, photoOf, saleOf } from './stock-phone.ts';

vi.mock(import('../src/offline/copy.ts'), async () => ({}));

const itemOf = (id: string, more: Partial<Item> = {}): Item => ({
  id,
  sellerId: 'shop',
  card: {
    id: `card ${id}`,
    sport: 'basketball',
    brand: 'Panini',
    year: '2024-25',
    setName: 'Prizm',
    insertName: '',
    cardNumber: '12',
    variation: '',
    parallel: 'Silver',
    player: 'Luka Dončić',
    makerCode: null,
    isAutograph: null,
    isRookie: null,
    source: 'seller',
  },
  sealedProduct: null,
  slab: { grader: 'PSA', certNumber: '55667788', grade: '10', check: 'not_checked' },
  serial: '12/99',
  priceCents: 42_000,
  costCents: 12_345,
  currency: 'USD',
  visibility: 'live',
  saleState: 'available',
  ships: true,
  photos: [],
  flags: [],
  removal: null,
  version: 1,
  createdAt: '2026-12-27T12:00:00Z',
  updatedAt: '2026-12-27T12:00:00Z',
  ...more,
});
const idsOf = (lines: readonly Line[]) => lines.map(({ id }) => id);

test('what waits is laid over the copy: new cards first, sold ones marked, and what is sent and sold gone', () => {
  const [a, b, c] = [itemOf('a'), itemOf('b'), itemOf('c')];
  const fresh = addOf();
  const lines = linesOf(
    [a, b, c],
    [fresh, saleOf({ itemId: 'b' }), saleOf({ itemId: 'c' }, { state: 'done' })],
    'shop',
  );
  expect(idsOf(lines)).toEqual([fresh.id, 'a', 'b']);
  expect(lines.map(({ sale }) => sale?.state)).toEqual([undefined, undefined, 'waiting']);
  expect(lines[0]).toMatchObject({ ref: { addId: fresh.id }, priceCents: 42_000 });
});

test('a card that this phone has added is there once, before and after the copy knows it', () => {
  const sent = addOf({ state: 'done', itemId: 'new' });
  expect(linesOf([], [sent], 'shop')).toMatchObject([{ id: 'new', ref: { itemId: 'new' } }]);
  expect(linesOf([itemOf('new')], [sent], 'shop')).toMatchObject([
    { id: 'new', item: { id: 'new' } },
  ]);
  // Its sale was made when it had no id yet.
  const sold = saleOf({ addId: sent.id });
  expect(linesOf([itemOf('new')], [sent, sold], 'shop')).toMatchObject([{ sale: { id: sold.id } }]);
  expect(linesOf([itemOf('new')], [sent, { ...sold, state: 'done' }], 'shop')).toEqual([]);
});

test('nothing of another shop is in the list', () => {
  expect(linesOf([], [addOf({ sellerId: 'other' })], 'shop')).toEqual([]);
});

test('finds a card by all of its words, without accents, and by its numbers', () => {
  const lines = linesOf([itemOf('a'), itemOf('b', { card: null })], [], 'shop');
  const find = (words: string) => idsOf(search(lines, words));
  expect(find('')).toEqual(['a', 'b']);
  expect(find('doncic SILVER prizm')).toEqual(['a']);
  expect(find(' 12/99 psa ')).toEqual(['a']);
  expect(find('5566')).toEqual(['a', 'b']);
  expect(find('doncic gold')).toEqual([]);
  expect(find('12345')).toEqual([]); // what it has cost is no word of it
});

test('each filter has its cards', () => {
  const notice = { noticeId: 'n', reason: 'fake', note: '', at: '', canAnswer: false } as const;
  const photo = { id: 'p', kind: 'front', problem: null, thumbnail: null } as const;
  const items = [
    itemOf('live'),
    itemOf('hold', { saleState: 'reserved' }),
    itemOf('next_show', { visibility: 'next_show' }),
    itemOf('teaser', { visibility: 'teaser' }),
    itemOf('private', { visibility: 'private' }),
    itemOf('unnamed', { visibility: 'private', card: null }),
    itemOf('flag', { flags: ['duplicate_cert'] }),
    itemOf('removed', { visibility: 'private', removal: notice }),
    itemOf('photo', { photos: [{ ...photo, status: 'rejected', certCheck: null }] }),
    itemOf('number', { photos: [{ ...photo, status: 'ready', certCheck: 'unreadable' }] }),
  ];
  const { id: fresh, ...entry } = addOf();
  const lines = linesOf(items, [{ ...entry, id: fresh }], 'shop');
  const shown = (name: string) => idsOf(lines.filter((line) => fits(line, readFilter(name))));
  expect(shown('all')).toHaveLength(11);
  expect(shown('live')).toEqual(['live', 'hold', 'flag', 'photo', 'number']);
  expect(shown('hold')).toEqual(['hold']);
  expect(shown('next_show')).toEqual(['next_show']);
  expect(shown('teaser')).toEqual(['teaser']);
  expect(shown('private')).toEqual([fresh, 'private', 'unnamed', 'removed']);
  expect(shown('unnamed')).toEqual([fresh, 'unnamed']);
  expect(shown('look')).toEqual(['flag', 'removed', 'photo', 'number']);
  expect(readFilter('something else')).toBe('all');
});

test('a card that is added again has everything but its cost', () => {
  expect(againOf(itemOf('a'))).toEqual({
    cardId: 'card a',
    slab: { grader: 'PSA', certNumber: '55667788', grade: '10' },
    serial: '12/99',
    priceCents: 42_000,
    ships: false,
  });
});

test('the show that is on comes by itself, and one of next month is no choice', () => {
  const at = Date.parse('2026-12-27T18:00:00Z');
  const table = (id: string, from: string, to: string, more: object = {}): Table =>
    ({
      id,
      status: 'confirmed',
      tableNumber: '1',
      show: { id, name: id, startsAt: from, endsAt: to, isCancelled: false, ...more },
    }) as Table; // placesOf() reads no more of it
  const tables = [
    table('later', '2027-01-20T15:00:00Z', '2027-01-21T15:00:00Z'),
    table('tomorrow', '2026-12-28T15:00:00Z', '2026-12-29T15:00:00Z'),
    table('now', '2026-12-27T15:00:00Z', '2026-12-28T15:00:00Z'),
    table('cancelled', '2026-12-27T15:00:00Z', '2026-12-28T15:00:00Z', { isCancelled: true }),
    { ...table('refused', '2026-12-27T15:00:00Z', '2026-12-28T15:00:00Z'), status: 'refused' },
  ] satisfies Table[];
  const { shows, present } = placesOf(tables, at);
  expect(shows.map(({ id }) => id)).toEqual(['tomorrow', 'now']);
  expect(present?.id).toBe('now');
  expect(placesOf([], at).present).toBeUndefined();
});

test('"Copy as text" has all that somebody needs, and never what the card has cost', () => {
  const card = addOf({
    title: 'PSA 12345678',
    body: {
      slab: { grader: 'PSA', certNumber: '12345678', grade: '9' },
      priceCents: 42_000,
      costCents: 12_300,
    },
  });
  expect(asText(card)).toContain('PSA 12345678');
  expect(asText(card)).toContain('$420');
  expect(asText(card)).not.toContain('123.00');
  const sale = saleOf({ itemId: 'a' }, { title: 'Marcus Vale', showName: 'Dallas Card Show' });
  expect(asText(sale).split('\n')).toEqual([
    'Marcus Vale',
    'Sold for $380',
    expect.stringMatching(/^Dec 27, \d+:00 [AP]M$/),
    'Dallas Card Show',
  ]);
  expect(entryText(photoOf({ itemId: 'a' }, { side: 'back' }))).toBe('Photo of the back');
  expect(entryText(addOf({ upc: '012345678905', body: {} }))).toBe('New box · Ask me');
});
