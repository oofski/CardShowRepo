import { expect, test, vi } from 'vitest';

import type { Hold, Item, Table } from '../src/offline/copy.ts';
import type { Entry } from '../src/offline/entries.ts';
import { asText, entryText, lateText } from '../src/screens/stock/entry-text.ts';
import {
  againOf,
  FILTERS,
  fits,
  type Line,
  linesOf,
  placesOf,
  readFilter,
  search,
  takenDownText,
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
  inCollection: false,
  isShownInCollection: false,
  takesCollectionOffers: true,
  handedOverOfferId: null,
  photos: [],
  flags: [],
  removal: null,
  version: 1,
  createdAt: '2026-12-27T12:00:00Z',
  updatedAt: '2026-12-27T12:00:00Z',
  ...more,
});
const START = Date.parse('2026-12-27T18:00:00Z');
const copyOf = (items: Item[], holds: Hold[] = []) => ({ items, holds });
const idsOf = (lines: readonly Line[]) => lines.map(({ id }) => id);

test('what waits is laid over the copy: new cards first, sold ones marked, and what is sent and sold gone', () => {
  const [a, b, c] = [itemOf('a'), itemOf('b'), itemOf('c')];
  const fresh = addOf();
  const waiting = [fresh, saleOf({ itemId: 'b' }), saleOf({ itemId: 'c' }, { state: 'done' })];
  const lines = linesOf(copyOf([a, b, c]), waiting, 'shop', START);
  expect(idsOf(lines)).toEqual([fresh.id, 'a', 'b']);
  expect(lines.map(({ sale }) => sale?.state)).toEqual([undefined, undefined, 'waiting']);
  expect(lines[0]).toMatchObject({ ref: { addId: fresh.id }, priceCents: 42_000 });
});

test('a card that this phone has added is there once, and gone when somebody has sold or deleted it', () => {
  const card = addOf();
  const sent = addOf({ ...card, state: 'done', itemId: 'new' });
  expect(idsOf(linesOf(copyOf([]), [card], 'shop', START))).toEqual([card.id]);
  const known = copyOf([itemOf('new')]);
  expect(linesOf(known, [sent], 'shop', START)).toMatchObject([{ id: 'new', item: { id: 'new' } }]);
  expect(linesOf(copyOf([]), [sent], 'shop', START)).toEqual([]);
  // Its sale was made when it had no id yet.
  const sold = saleOf({ addId: sent.id });
  expect(linesOf(known, [sent, sold], 'shop', START)).toMatchObject([{ sale: { id: sold.id } }]);
  expect(linesOf(known, [sent, { ...sold, state: 'done' }], 'shop', START)).toEqual([]);
});

test('a card whose answer got lost is there once, as soon as the copy has its slab', () => {
  const card = addOf({ body: { slab: { grader: 'PSA', certNumber: '55667788' } } });
  const lost = { ...card, isUnclear: true };
  const known = copyOf([itemOf('new')]);
  expect(idsOf(linesOf(known, [lost], 'shop', START))).toEqual(['new']);
  const sold = saleOf({ addId: card.id });
  expect(linesOf(known, [lost, sold], 'shop', START)).toMatchObject([{ sale: { id: sold.id } }]);
  // Without a lost answer it is a second one, and somebody has said so.
  expect(idsOf(linesOf(known, [card], 'shop', START))).toEqual([card.id, 'new']);
  const noNumber = { ...lost, body: { slab: { grader: 'PSA' as const } } };
  const other = copyOf([itemOf('raw', { slab: null }), itemOf('new')]);
  expect(idsOf(linesOf(other, [noNumber], 'shop', START))).toEqual([card.id, 'raw', 'new']);
});

test('a card is on hold until its hold is over, also when nobody can ask the API', () => {
  const items = ['over', 'now', 'until paid', 'of a bid'].map((id) =>
    itemOf(id, { saleState: 'reserved' }),
  );
  const holdOf = (itemId: string, expiresAt: string | null) =>
    ({ itemId, hold: { expiresAt } }) as Hold; // linesOf() reads no more of it
  const holds = [
    holdOf('over', '2026-12-27T17:59:59Z'),
    holdOf('now', '2026-12-27T18:10:00Z'),
    holdOf('until paid', null),
  ];
  const lines = linesOf(copyOf(items, holds), [], 'shop', START);
  expect(idsOf(lines.filter((line) => fits(line, 'hold')))).toEqual([
    'now',
    'until paid',
    'of a bid',
  ]);
});

test('nothing of another shop is in the list', () => {
  expect(linesOf(copyOf([]), [addOf({ sellerId: 'other' })], 'shop', START)).toEqual([]);
});

test('finds a card by all of its words, without accents, and by its numbers', () => {
  const lines = linesOf(copyOf([itemOf('a'), itemOf('b', { card: null })]), [], 'shop', START);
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
    itemOf('collected', { visibility: 'private', inCollection: true, isShownInCollection: true }),
    itemOf('hidden', { visibility: 'private', inCollection: true }),
    itemOf('flag', { flags: ['duplicate_cert'] }),
    itemOf('removed', { visibility: 'private', removal: notice }),
    itemOf('photo', { photos: [{ ...photo, status: 'rejected', certCheck: null }] }),
    itemOf('number', { photos: [{ ...photo, status: 'ready', certCheck: 'unreadable' }] }),
  ];
  const { id: fresh, ...entry } = addOf();
  const lines = linesOf(copyOf(items), [{ ...entry, id: fresh }], 'shop', START);
  const shown = (name: string) => idsOf(lines.filter((line) => fits(line, readFilter(name))));
  expect(shown('all')).toHaveLength(13);
  expect(shown('live')).toEqual(['live', 'hold', 'flag', 'photo', 'number']);
  expect(shown('hold')).toEqual(['hold']);
  expect(shown('next_show')).toEqual(['next_show']);
  expect(shown('teaser')).toEqual(['teaser']);
  // What everybody sees in the collection is not only for the shop.
  expect(shown('private')).toEqual([fresh, 'private', 'unnamed', 'hidden', 'removed']);
  expect(shown('collection')).toEqual(['collected']);
  expect(shown('unnamed')).toEqual([fresh, 'unnamed']);
  expect(shown('look')).toEqual(['flag', 'removed', 'photo', 'number']);
  // What is sold on this phone stands under "All" only.
  const [sold] = linesOf(copyOf([itemOf('live')]), [saleOf({ itemId: 'live' })], 'shop', START);
  expect(FILTERS.filter(({ name }) => sold && fits(sold, name))).toMatchObject([{ name: 'all' }]);
  expect(readFilter('something else')).toBe('all');
});

test('whoever takes cards down reads which of them everybody still sees', () => {
  expect(takenDownText(3, 0, 'your collection')).toBe('Only your shop sees them then.');
  expect(takenDownText(3, 1, 'your collection')).toBe(
    'Only your shop sees them then, but everyone still sees 1 of them in your collection.',
  );
  expect(takenDownText(2, 2, 'the collection of the owner')).toBe(
    'Nobody can buy them then, but everyone still sees them in the collection of the owner.',
  );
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
  const { shows, present } = placesOf(tables, START);
  expect(shows.map(({ id }) => id)).toEqual(['tomorrow', 'now']);
  expect(present?.id).toBe('now');
  expect(placesOf([], START).present).toBeUndefined();
});

test('after a show has closed it can still be chosen, and nothing comes by itself', () => {
  const show = { startsAt: '2026-12-27T15:00:00Z', endsAt: '2026-12-27T17:55:00Z' };
  const over = { status: 'confirmed', show: { id: 'over', ...show, isCancelled: false } } as Table;
  expect(placesOf([over], START)).toMatchObject({ shows: [{ id: 'over' }], isOneOver: true });
  expect(placesOf([over], START).present).toBeUndefined();
  const next = { ...over, show: { ...over.show, id: 'next', endsAt: '2026-12-28T17:55:00Z' } };
  expect(placesOf([over, next], START).present?.id).toBe('next');
  expect(placesOf([next], START).isOneOver).toBe(false);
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
    expect.stringMatching(/^Dec 27, (?:2026, )?\d+:00 [AP]M$/), // with the year, once it is another one
    'Dallas Card Show',
  ]);
  expect(entryText(photoOf({ itemId: 'a' }, { side: 'back' }))).toBe('Photo of the back');
  expect(entryText(addOf({ upc: '012345678905', body: {} }))).toBe('New box · Ask me');
});

test('whoever is too late to change something reads that a sale is final, and where the rest can still be changed', () => {
  const sale = saleOf({ itemId: 'a' });
  const card = addOf({ body: { priceCents: 6_000 } });
  const photo = photoOf({ itemId: 'a' }, { side: 'back' });
  const collected = addOf({ isForCollection: true });
  const sent = (entry: Entry) => lateText({ ...entry, state: 'done' }).text;
  expect(sent(sale)).toMatch(/^It cannot be changed any more\. Sold for \$380/);
  expect(sent(card)).toBe(
    'You can change or delete it on its page in your inventory. New card · $60',
  );
  expect(sent(photo)).toBe('You can delete it on the page of its card. Photo of the back');
  // No price, because nobody has asked for one.
  expect(sent(collected)).toBe(
    'You can change or delete it on its page in your collection. New card for your collection',
  );
  const underWay = (entry: Entry) => lateText({ ...entry, isUnclear: true }).text;
  expect(underWay(sale)).toBe(
    'It cannot be changed any more. We know in a moment whether it has arrived.',
  );
  expect(underWay(card)).toBe(
    'You can change or delete it in your inventory as soon as it has arrived.',
  );
  expect(underWay(collected)).toBe(
    'You can change or delete it in your collection as soon as it has arrived.',
  );
  expect(underWay(photo)).toBe(
    'You can delete it on the page of its card as soon as it has arrived.',
  );
});
