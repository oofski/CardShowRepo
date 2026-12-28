import { expect, test } from 'vitest';

import type { Entry, PhotoEntry } from '../src/offline/entries.ts';
import { finished, nextEntry } from '../src/offline/verdicts.ts';
import { addOf, photoOf, saleOf } from './stock-phone.ts';

// A front or back that somebody takes again. The API keeps the one that it hears of last.

const NOW = '2026-12-27T20:00:00.000Z';
const at = (minute: number) => ({ madeAt: `2026-12-27T10:${minute + 10}:00.000Z` });
const next = (all: readonly Entry[], sending: string[] = []) =>
  nextEntry(all, { userId: 'sam', lane: 'photos', sending: new Set(sending) })?.id;

const item = { itemId: 'item' };
const blurred = photoOf(item, { ...at(1), isUnclear: true, tries: 2 });
const sharp = photoOf(item, at(2));

test('the new one waits until the one before has arrived, however often that has failed', () => {
  expect(next([sharp, blurred])).toBe(blurred.id);
  // On its way, or asleep for a moment.
  expect(next([sharp, blurred], [blurred.id])).toBeUndefined();
  expect(next([sharp, { ...blurred, state: 'done' }])).toBe(sharp.id);
});

test('also when one of them was taken before the card had an id', () => {
  const card = addOf({ state: 'done', itemId: 'item' });
  const early = { ...blurred, item: { addId: card.id } };
  expect(next([card, sharp, early], [early.id])).toBeUndefined();
});

test('nothing else waits for it: another side, card or person, or one that needs the person', () => {
  const isBlocked = (one: Partial<PhotoEntry>, other: Partial<PhotoEntry> = {}) =>
    next(
      [
        { ...blurred, ...other },
        { ...sharp, ...one },
      ],
      [blurred.id],
    ) === undefined;
  expect(isBlocked({})).toBe(true);
  expect(isBlocked({ side: 'back' })).toBe(false);
  expect(isBlocked({ item: { itemId: 'other' } })).toBe(false);
  expect(isBlocked({}, { userId: 'somebody' })).toBe(false);
  expect(isBlocked({}, { state: 'stuck' })).toBe(false);
  // Of these all stay.
  expect(isBlocked({ side: 'other' }, { side: 'other' })).toBe(false);
});

test('one that was stuck goes as soon as the new one is there, or "Try again" would bring it back', () => {
  const stuck = photoOf(item, { ...at(1), state: 'stuck' });
  const later = photoOf(item, at(3));
  const [back, other] = [
    photoOf(item, { ...at(1), side: 'back', state: 'stuck' }),
    photoOf({ itemId: 'other' }, { ...at(1), state: 'stuck' }),
  ];
  const { drop } = finished([stuck, sharp, later, back, other], sharp, { id: 'photo' }, NOW);
  expect(drop).toEqual([stuck.id]);
});

test('a sale still goes before the photos', () => {
  const sale = saleOf(item, { state: 'waiting' });
  expect(next([sale, blurred, sharp])).toBeUndefined();
});
