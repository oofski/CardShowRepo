import { expect, test } from 'vitest';

import type { isSaved } from '../src/screens/capture/item-draft.ts';
import {
  isAllOurs,
  noteMade,
  noteRefused,
  noteSent,
  partsOnTheWay,
  withoutLater,
} from '../src/screens/capture/own-changes.ts';

type Known = Parameters<typeof isSaved>[1];
const cardOf = (version: number, more: Partial<Known> = {}) => ({
  version,
  card: null,
  sealedProduct: null,
  slab: null,
  serial: null,
  priceCents: 42_000,
  costCents: null,
  visibility: 'live' as const,
  ships: false,
  inCollection: false,
  isShownInCollection: false,
  takesCollectionOffers: true,
  handedOverOfferId: null,
  saleState: 'available' as const,
  ...more,
});
let cards = 0;
const newCard = () => `card-${(cards += 1)}`;

test('what has an answer is ours, and one version of somebody else in between is enough to ask', () => {
  const id = newCard();
  noteMade(id, 2);
  noteMade(id, 3);
  expect(isAllOurs(id, cardOf(1), cardOf(3))).toBe(true);
  expect(isAllOurs(id, cardOf(1), cardOf(4))).toBe(false);
  noteMade(id, 5);
  expect(isAllOurs(id, cardOf(3), cardOf(5))).toBe(false); // the fourth is of a colleague
  expect(isAllOurs(id, cardOf(4), cardOf(5))).toBe(true);
  expect(isAllOurs(id, cardOf(5), cardOf(5))).toBe(false); // nothing is new
  expect(isAllOurs(newCard(), cardOf(1), cardOf(2))).toBe(false);
});

test('without an answer the card has to show it', () => {
  const id = newCard();
  noteSent(id, 1, { priceCents: 39_500 });
  noteSent(id, 1, { visibility: 'private' });
  expect(isAllOurs(id, cardOf(1), cardOf(2, { serial: '12/99' }))).toBe(false);
  // Two versions further nobody knows any more what the first one was.
  expect(isAllOurs(id, cardOf(1), cardOf(3, { priceCents: 39_500 }))).toBe(false);
  expect(isAllOurs(id, cardOf(1), cardOf(2, { visibility: 'private' }))).toBe(true);
  // From now on it is known, whatever comes next.
  noteMade(id, 3);
  expect(isAllOurs(id, cardOf(1), cardOf(3))).toBe(true);
});

test('a colleague who changes something else is never taken for this phone', () => {
  // The card was for sale already, or their change was as this person wanted it, too.
  const id = newCard();
  noteSent(id, 1, { visibility: 'live' });
  noteSent(id, 1, { priceCents: 39_500 });
  expect(isAllOurs(id, cardOf(1), cardOf(2, { priceCents: 45_000 }))).toBe(false);
  expect(isAllOurs(id, cardOf(1), cardOf(2, { priceCents: 39_500, serial: '1/99' }))).toBe(false);
  expect(isAllOurs(id, cardOf(1), cardOf(2, { saleState: 'reserved' }))).toBe(false);
  const card = { id: 'other', player: 'Sam' } as never;
  expect(isAllOurs(id, cardOf(1), cardOf(2, { card, priceCents: 39_500 }))).toBe(false);
  expect(isAllOurs(id, cardOf(1), cardOf(2, { priceCents: 39_500 }))).toBe(true);

  // What was changed from here before that may be different, and nothing else.
  const next = newCard();
  noteSent(next, 1, { priceCents: 39_500 });
  noteMade(next, 2);
  noteSent(next, 2, { visibility: 'private' });
  const both = { priceCents: 39_500, visibility: 'private' } as const;
  expect(isAllOurs(next, cardOf(1), cardOf(3, { ...both, serial: '1/99' }))).toBe(false);
  expect(isAllOurs(next, cardOf(1), cardOf(3, both))).toBe(true);
});

test('after a no of the API the same change is one of somebody else', () => {
  const id = newCard();
  const change = { priceCents: 39_500 };
  const refused = noteSent(id, 1, change);
  noteSent(id, 1, { serial: '12/99' });
  noteRefused(id, refused);
  expect(isAllOurs(id, cardOf(1), cardOf(2, change))).toBe(false);
  expect(isAllOurs(id, cardOf(1), cardOf(2, { serial: '12/99' }))).toBe(true);
});

test('what is on its way can still change, and what got lost only the version that it was for', () => {
  const id = newCard();
  expect([...partsOnTheWay(id, 1)]).toEqual([]);
  const price = noteSent(id, 1, { priceCents: 1 });
  const slab = noteSent(id, 1, { slab: null });
  const name = noteSent(id, 1, { sealedProductId: 'a' });
  const refused = noteSent(id, 1, { serial: null });
  noteRefused(id, refused);
  const parts = ['priceCents', 'grader', 'certNumber', 'grade', 'card'];
  expect([...partsOnTheWay(id, 1)]).toEqual(parts);
  // The app sends it again for a newer version, as long as it is at it.
  expect([...partsOnTheWay(id, 5)]).toEqual(parts);
  price.state = 'lost';
  slab.state = 'over';
  expect([...partsOnTheWay(id, 1)]).toEqual(['priceCents', 'card']);
  expect([...partsOnTheWay(id, 2)]).toEqual(['card']);
  name.state = 'over';
  expect([...partsOnTheWay(id, 2)]).toEqual([]);
});

test('an earlier change that is sent once more leaves alone what was changed after it', () => {
  const id = newCard();
  const change = { priceCents: 38_000, serial: '12/99', cardId: 'a', slab: null };
  const first = noteSent(id, 1, change);
  expect(withoutLater(id, first)).toEqual(change);
  noteSent(id, 2, { priceCents: 42_000 });
  const rest = { serial: '12/99', cardId: 'a', slab: null };
  expect(withoutLater(id, first)).toEqual(rest);
  // It keeps its place, however often it goes out.
  const again = noteSent(id, 3, rest, first.order);
  expect(withoutLater(id, again)).toEqual(rest);
  const typed = { sport: 'golf', year: '2025', brand: 'Topps', setName: 'Chrome', player: 'Sam' };
  const later = noteSent(id, 4, { card: typed as never });
  expect(withoutLater(id, again)).toEqual({ serial: '12/99', slab: null });
  expect(withoutLater(id, later)).toEqual({ card: typed });
  // What the API has refused has changed nothing.
  noteRefused(id, later);
  expect(withoutLater(id, again)).toEqual(rest);
});
