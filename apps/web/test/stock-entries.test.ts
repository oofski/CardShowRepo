import { expect, test } from 'vitest';

import {
  type AddEntry,
  again,
  changed,
  type Entry,
  kept,
  needsYou,
  type SaleEntry,
} from '../src/offline/entries.ts';
import { finished, outdated, verdictOf, without } from '../src/offline/verdicts.ts';
import { ApiError } from '../src/api/call.ts';
import { addOf, photoOf, saleOf } from './stock-phone.ts';

const NOW = '2026-12-27T20:00:00.000Z';
const cheaper = (entry: Entry): Entry =>
  entry.kind === 'sale' ? { ...entry, body: { ...entry.body, priceCents: 1 } } : entry;

test('nobody changes or deletes what may have arrived already', () => {
  const sale = saleOf({ itemId: 'a' }, { isUnclear: true });
  expect(changed([sale], sale.id, cheaper)).toBeUndefined();
  expect(changed([sale], sale.id, 'delete')).toBeUndefined();
  const clear = { ...sale, isUnclear: false };
  expect(changed([clear], sale.id, cheaper)).toEqual({ put: [cheaper(clear)], drop: [] });
  expect(changed([clear], sale.id, 'delete')).toEqual({ drop: [sale.id] });
  expect(changed([clear], 'another', 'delete')).toBeUndefined();
});

test('what broke three times can only be deleted, and not get another price', () => {
  const sale = saleOf({ itemId: 'a' }, { isUnclear: true, state: 'stuck', tries: 3 });
  expect(changed([sale], sale.id, cheaper)).toBeUndefined();
  expect(changed([sale], sale.id, 'delete')).toEqual({ drop: [sale.id] });
});

// A sheet can be open while it goes out, from another tab for example.
test('what the API has said yes to does not go out with another price, and is not "deleted"', () => {
  const sale = saleOf({ itemId: 'a' }, { state: 'done', doneAt: NOW });
  expect(changed([sale], sale.id, (one) => again(cheaper(one)))).toBeUndefined();
  expect(changed([sale], sale.id, 'delete')).toBeUndefined();
  const seen = { ...sale, notes: [] };
  expect(changed([sale], sale.id, () => seen)).toEqual({ put: [seen], drop: [] });
});

test('a new card that is deleted takes its photos and its sale along, and nothing else', () => {
  const card = addOf();
  const [front, sale] = [photoOf({ addId: card.id }), saleOf({ addId: card.id })];
  const other = photoOf({ itemId: 'other' });
  expect(changed([card, front, sale, other], card.id, 'delete')).toEqual({
    drop: [card.id, front.id, sale.id],
  });
});

test('a sale that was about another card is replaced in one step', () => {
  const sale = saleOf({ itemId: 'a' }, { state: 'stuck' });
  const other = { ...sale, id: 'new', item: { itemId: 'b' } };
  expect(changed([sale], sale.id, () => other)).toEqual({ put: [other], drop: [sale.id] });
});

test('after a sale its photos go, and the price of the API counts', () => {
  const card = addOf({ state: 'done', itemId: 'new' });
  const sale = saleOf({ itemId: 'new' });
  const [mine, sent] = [photoOf({ addId: card.id }), photoOf({ itemId: 'new' }, { state: 'done' })];
  const other = photoOf({ itemId: 'other' });
  const all = [card, sale, mine, sent, other];
  const done = finished(all, sale, { id: 's', priceCents: 40_000, heldFor: null }, NOW);
  expect(done.drop).toEqual([mine.id]);
  const [saved] = done.put ?? [];
  expect(saved).toMatchObject({ state: 'done', doneAt: NOW, body: { priceCents: 40_000 } });
  expect(saved && needsYou(saved)).toBe(false);
});

test('somebody who had the card on hold stays on the list until the person has seen it', () => {
  const sale = saleOf({ itemId: 'a' });
  const heldFor = { handle: 'jordan_k', displayName: 'Jordan', threadId: 't' };
  const [saved] = finished([sale], sale, { id: 's', priceCents: 1, heldFor }, NOW).put ?? [];
  if (saved === undefined) throw new Error('Nothing was saved');
  expect(needsYou(saved)).toBe(true);
  const muchLater = Date.parse(NOW) + 30 * 86_400_000;
  expect(outdated([saved], muchLater)).toBeUndefined();
});

test('the link of an upload does not stay on the phone', () => {
  const photo = photoOf({ itemId: 'a' }, { url: 'https://storage/x?token=y', photoId: 'p' });
  expect(JSON.stringify(finished([photo], photo, { id: 'p' }, NOW))).not.toContain('token');
});

test('what was sent stays for a day', () => {
  const card: AddEntry = addOf({ state: 'done', itemId: 'new', doneAt: NOW });
  const at = (hours: number) => Date.parse(NOW) + hours * 3_600_000;
  expect(outdated([card], at(23))).toBeUndefined();
  expect(outdated([card], at(25))).toEqual({ drop: [card.id] });
  const unsent = [addOf(), saleOf({ itemId: 'a' }, { state: 'stuck' })];
  expect(outdated(unsent, at(9_999))).toBeUndefined();
});

// The random test found it: after a sign-out the card was gone from the phone, and its photos waited for it for ever.
test('photos and a sale know their card by the id of the API as soon as there is one', () => {
  const card = addOf();
  const [front, sale] = [photoOf({ addId: card.id }), saleOf({ addId: card.id })];
  const other = photoOf({ addId: 'other' });
  const { put } = finished([card, front, sale, other], card, { id: 'new' }, NOW);
  expect(put?.slice(1)).toEqual([
    { ...front, item: { itemId: 'new' } },
    { ...sale, item: { itemId: 'new' } },
  ]);
  // Also a photo that is taken after that, on a page that has not heard of it.
  const done: AddEntry = { ...card, state: 'done', itemId: 'new' };
  expect(kept([done], front)).toEqual({ put: [{ ...front, item: { itemId: 'new' } }] });
  expect(kept([card], front)).toEqual({ put: [front] });
  expect(kept([card, front], front)).toBeUndefined();
});

test('a sale goes on without its offer and its show, and says so', () => {
  const sale = saleOf({ itemId: 'a' }, { isUnclear: true });
  const alone = without(without(sale, 'offerId'), 'showId') as SaleEntry;
  expect(alone.body).toEqual({ priceCents: 38_000, soldAt: sale.body.soldAt, showId: null });
  expect(alone).toMatchObject({ notes: ['no_such_offer', 'no_such_show'], isUnclear: false });
});

test('"not now" does not make a lost answer clear', () => {
  const lost = saleOf({ itemId: 'a' }, { isUnclear: true });
  const busy = new ApiError('POST /v1/items', 429, { code: 'too_many_requests' }, 9_000);
  expect(verdictOf(lost, busy)).toMatchObject({ what: 'later', isUnclear: true });
  const many = new ApiError('POST /v1/items', 409, { code: 'too_many_uploads' });
  expect(verdictOf(photoOf({ itemId: 'a' }, { isUnclear: true }), many)).toMatchObject({
    isUnclear: true,
  });
});

test('an app that is too old waits for the new one, and nothing is stuck because of it', () => {
  const old = new ApiError('POST /v1/items', 426, { code: 'update_required' });
  expect(verdictOf(addOf(), old)).toMatchObject({ what: 'stop' });
});
