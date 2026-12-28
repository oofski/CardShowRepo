import { expect, test } from 'vitest';

import { ApiError } from '../src/api/call.ts';
import { countUnsent } from '../src/leave.ts';
import {
  type AddEntry,
  type Entry,
  isSameItem,
  itemIdOf,
  type PhotoEntry,
  type SaleEntry,
} from '../src/offline/entries.ts';
import { type Lane, nextEntry, verdictOf } from '../src/offline/verdicts.ts';

let made = 0;
const common = () => ({
  id: `e${(made += 1)}`,
  userId: 'sam',
  sellerId: 'shop',
  madeAt: new Date(made * 1_000).toISOString(),
  title: 'A card',
  state: 'waiting' as const,
  isUnclear: false,
  tries: 0,
});
const add = (more: Partial<AddEntry> = {}): AddEntry => ({
  ...common(),
  kind: 'add',
  body: { slab: { grader: 'PSA', certNumber: '12345678' } },
  ...more,
});
const sale = (item: SaleEntry['item'], more: Partial<SaleEntry> = {}): SaleEntry => ({
  ...common(),
  kind: 'sale',
  item,
  body: { priceCents: 42_000, showId: 's', soldAt: '2026-12-27T18:00:00Z', offerId: 'o' },
  ...more,
});
const photo = (item: PhotoEntry['item'], more: Partial<PhotoEntry> = {}): PhotoEntry => ({
  ...common(),
  kind: 'photo',
  item,
  side: 'front',
  contentType: 'image/jpeg',
  bytes: 1_000,
  ...more,
});
const next = (all: Entry[], lane: Lane = 'small', sending: string[] = [], userId = 'sam') =>
  nextEntry(all, { userId, lane, sending: new Set(sending) });

test('a sale goes before a new item, and otherwise what was made first', () => {
  const [first, second] = [add(), add()];
  const sold = sale({ itemId: 'known' });
  expect(next([second, first, sold])).toBe(sold);
  expect(next([second, first])).toBe(first);
  expect(next([])).toBeUndefined();
});

test('a photo and a sale of something new wait until the API has given it an id', () => {
  const card = add();
  const sold = sale({ addId: card.id });
  const front = photo({ addId: card.id });
  expect(next([sold, card])).toBe(card);
  expect(next([card, front], 'photos')).toBeUndefined();
  const done: AddEntry = { ...card, state: 'done', itemId: 'new' };
  expect(itemIdOf(sold, [done, sold])).toBe('new');
  expect(next([done, sold])).toBe(sold);
  expect(next([done, front], 'photos')).toBe(front);
});

test('photos have a lane of their own: fronts first, and one that fails lets the others go first', () => {
  const back = photo({ itemId: 'a' }, { side: 'back' });
  const front = photo({ itemId: 'b' });
  const failed = photo({ itemId: 'c' }, { tries: 2 });
  const card = add();
  expect(next([back, failed, front, card], 'photos')).toBe(front);
  expect(next([back, failed, front], 'photos', [front.id])).toBe(back);
  expect(next([back, failed, front], 'photos', [front.id, back.id])).toBe(failed);
  expect(next([back, card], 'small')).toBe(card);
});

test.each(['waiting', 'stuck', 'draft'] as const)(
  'no photo goes out while a sale of the same card is %s',
  (state) => {
    const card = add({ state: 'done', itemId: 'new' });
    const front = photo({ itemId: 'new' });
    const other = photo({ itemId: 'other' });
    // The sale was made before the item had an id. It is still the same card.
    const sold = sale({ addId: card.id }, { state });
    expect(isSameItem(sold, front, [card, sold, front])).toBe(true);
    expect(next([card, sold, front, other], 'photos')).toBe(other);
    expect(next([card, { ...sold, state: 'done' }, front], 'photos')).toBe(front);
  },
);

test('nothing of somebody else goes out, and nothing that is done, stuck or a draft', () => {
  const others = add({ userId: 'jordan' });
  expect(next([others])).toBeUndefined();
  expect(next([others], 'small', [], 'jordan')).toBe(others);
  const states = (['done', 'stuck', 'draft'] as const).map((state) => add({ state }));
  expect(next(states)).toBeUndefined();
});

const refused = (status: number, code?: string, waitMs?: number) =>
  new ApiError(
    'POST /v1/items',
    status,
    code === undefined ? {} : { code, message: 'Words', requestId: 'r' },
    waitMs,
  );

test('a yes only counts when it has an id', () => {
  expect(verdictOf(add(), { id: 'new' })).toEqual({ what: 'done' });
  const later = { what: 'later', waitMs: 5_000, isUnclear: true, tries: 0 };
  // The Wi-Fi of a hall can say yes to everything.
  for (const answer of [{}, { status: 'ok' }, { id: 7 }, null, undefined, 'yes']) {
    expect(verdictOf(add(), answer)).toEqual(later);
  }
});

test.each([
  ['no answer', refused(0), 5_000],
  ['408', refused(408), 5_000],
  ['a page of others with 502', refused(502), 5_000],
  ['a page of others with 200', refused(200), 5_000],
  ['503', refused(503, 'unavailable', 9_000), 9_000],
])('%s: later, and it stays unclear', (_, error, waitMs) => {
  expect(verdictOf(sale({ itemId: 'a' }), error)).toEqual({
    what: 'later',
    waitMs,
    isUnclear: true,
    tries: 0,
  });
});

test('429: later, and it is clear that nothing was done', () => {
  expect(verdictOf(add(), refused(429, 'too_many_requests', 180_000))).toEqual({
    what: 'later',
    waitMs: 180_000,
    isUnclear: false,
    tries: 0,
  });
});

test('500 of ours: later, and the third time the person has to look', () => {
  const error = refused(500, 'internal_error');
  expect(verdictOf(add(), error)).toMatchObject({ what: 'later', isUnclear: true, tries: 1 });
  expect(verdictOf(add({ tries: 1 }), error)).toMatchObject({ what: 'later', tries: 2 });
  expect(verdictOf(add({ tries: 2 }), error)).toEqual({
    what: 'stuck',
    problem: { status: 500, code: 'internal_error', message: 'Words', requestId: 'r' },
  });
});

test('401: call() has renewed the sign-in already, so the person signs in again', () => {
  expect(verdictOf(add(), refused(401, 'sign_in_required'))).toEqual({ what: 'sign_in' });
});

test.each(['account_suspended', 'account_required', 'verification_required'])(
  '%s stops everything',
  (code) => {
    expect(verdictOf(add(), refused(403, code))).toMatchObject({ what: 'stop', problem: { code } });
  },
);

test('a sale goes on without an offer or a show that is not there any more', () => {
  const sold = sale({ itemId: 'a' });
  expect(verdictOf(sold, refused(409, 'no_such_offer'))).toEqual({
    what: 'without',
    field: 'offerId',
  });
  expect(verdictOf(sold, refused(409, 'no_such_show'))).toEqual({
    what: 'without',
    field: 'showId',
  });
});

test('a photo of a card that is sold goes, and anything else about such a card is a question', () => {
  expect(verdictOf(photo({ itemId: 'a' }), refused(409, 'not_available'))).toEqual({
    what: 'drop',
  });
  expect(verdictOf(sale({ itemId: 'a' }), refused(409, 'not_available')).what).toBe('stuck');
});

test('too many photos at once: in a minute', () => {
  expect(verdictOf(photo({ itemId: 'a' }), refused(409, 'too_many_uploads'))).toEqual({
    what: 'later',
    waitMs: 60_000,
    isUnclear: false,
    tries: 0,
  });
});

test.each([
  [400, 'invalid_request'],
  [403, 'owner_only'],
  [404, 'not_found'],
  [409, 'already_sold'],
  [409, 'sold_online'],
  [409, 'catalog_conflict'],
  [409, 'a_code_from_next_year'],
  [413, 'invalid_request'],
])('any other no, such as %i %s, waits for the person', (status, code) => {
  expect(verdictOf(sale({ itemId: 'a' }), refused(status, code))).toEqual({
    what: 'stuck',
    problem: { status, code, message: 'Words', requestId: 'r' },
  });
});

test('counts what is not sent yet', () => {
  const [card, sold, front] = [add(), sale({ itemId: 'a' }), photo({ itemId: 'a' })];
  expect(countUnsent([sold])).toBe('1 sale is');
  expect(countUnsent([sold, sold, sold])).toBe('3 sales are');
  expect(countUnsent([front, card, sold, sold])).toBe('2 sales, 1 card and 1 photo are');
});
