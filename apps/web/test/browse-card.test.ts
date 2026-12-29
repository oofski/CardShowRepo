import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import { offerNote, ownOffer, ownOfferText } from '../src/screens/browse/card-state.ts';
import { fitsTable } from '../src/screens/browse/find-table.ts';

type Listing = Parameters<typeof offerNote>[0];
type Offer = Answer<'GET /v1/deals'>['deals'][number];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-03T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

const at = (startsAt: string, endsAt: string): Listing['booths'][number] => ({
  id: 'b',
  tableNumber: '214',
  isConfirmed: true,
  show: { id: 's', name: 'Dallas Card Show', timeZone: 'America/Chicago', startsAt, endsAt },
});
const ON = at('2027-01-03T15:00:00Z', '2027-01-04T22:00:00Z');
const LATER = at('2027-01-09T15:00:00Z', '2027-01-10T22:00:00Z');
const card = (values: Partial<Listing> = {}): Listing => ({
  price: { state: 'amount', cents: 42_000 },
  isOnHold: false,
  booths: [ON],
  ships: false,
  ...values,
});

test('an offer needs a show that is on, or a card that is sent', () => {
  expect(offerNote(card(), false)).toBeUndefined();
  expect(offerNote(card({ price: { state: 'ask', cents: null } }), false)).toBeUndefined();
  expect(offerNote(card({ booths: [LATER] }), false)).toBe(
    'Offers start when the show opens: Sat, Jan 9',
  );
  expect(offerNote(card({ booths: [] }), false)).toBe('Offers start when it is at a show.');
  expect(offerNote(card({ booths: [LATER, ON] }), false)).toBeUndefined();
});

test('a card that is sent helps only while people can pay online', () => {
  expect(offerNote(card({ booths: [LATER], ships: true }), true)).toBeUndefined();
  expect(offerNote(card({ booths: [LATER], ships: true }), false)).toMatch(/^Offers start/);
});

test('nobody can make an offer for a teaser or a card on hold', () => {
  const teaser = card({ price: { state: 'coming_soon', cents: null }, ships: true });
  expect(offerNote(teaser, true)).toBe('Not for sale yet. Follow it, and we tell you.');
  expect(offerNote(teaser, true, true)).toBe('Not for sale yet.');
  expect(offerNote(card({ isOnHold: true, ships: true }), true)).toBe(
    'On hold for somebody else. Follow it, and look again.',
  );
});

const offer = (values: Partial<Offer> = {}) =>
  ({
    id: 'o',
    itemId: 'i',
    status: 'open',
    amountCents: 38_000,
    isYourTurn: false,
    expiresAt: '2027-01-03T18:47:00Z',
    hold: null,
    ...values,
  }) as Offer; // no more is read
const hold = (expiresAt: string | null): Offer['hold'] => ({
  id: 'h',
  isActive: true,
  expiresAt,
  endedBecause: null,
});

test('an own offer counts until its time is over', () => {
  const offers = [offer({ itemId: 'other' }), offer({ itemId: null }), offer()];
  expect(ownOffer(offers, 'i')).toBe(offers[2]);
  vi.setSystemTime(new Date('2027-01-03T18:47:00Z'));
  expect(ownOffer(offers, 'i')).toBeUndefined();
  // Once it was accepted, only the hold counts.
  expect(ownOffer([offer({ hold: hold('2027-01-03T19:00:00Z') })], 'i')).toBeDefined();
  expect(ownOffer([offer({ hold: hold(null) })], 'i')).toBeDefined();
});

test('the button says what somebody has offered, or that it is theirs', () => {
  const time = new Date('2027-01-03T18:47:00Z')
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace('\u202f', ' ');
  expect(ownOfferText(offer())).toBe(`Your offer: $380, until ${time}`);
  expect(ownOfferText(offer({ isYourTurn: true }))).toBe(`The seller asks $380, until ${time}`);
  const accepted = offer({ status: 'accepted', hold: hold('2027-01-03T18:47:00Z') });
  expect(ownOfferText(accepted)).toBe(`It is yours until ${time}`);
  expect(ownOfferText(offer({ status: 'accepted', hold: hold(null) }))).toBe('It is yours');
});

const seller = { handle: 'northside_cards', displayName: 'Northside Cards' };
test.each([
  ['214', '214', true],
  ['214', 'booth 214', true],
  ['214', 'Booth #214', true],
  ['214', 'booth number 214', true], // the label of the field where a seller types it
  ['12-A', 'booth number 12-a', true],
  ['North 5', 'booth number north 5', true],
  ['214', 'table 214', true], // the word on the signs of many shows
  ['214', 'booth 2', true], // while somebody types
  ['214', 'table 2', true],
  ['214', 'table 3', false],
  ['214-216', 'booths 214-216', true],
  ['214-216', 'tables 214-216', true],
  ['214-216', 'table 215', true],
  ['Hall 2, Table 14 and Table 15', 'booth 15', true],
  ['214-216', '215', true],
  ['214-216', '217', false],
  ['A12', 'a12', true],
  ['A12', '12', true], // a part of it
  ['533, 537', '535', false],
  ['Lobby', 'lob', true],
  [null, '214', false],
  [null, 'northside', true],
  ['3', '@north', true],
  ['3', '', true],
])('booth %s, looked for as "%s": %s', (tableNumber, text, isFound) => {
  expect(fitsTable({ tableNumber, seller }, text)).toBe(isFound);
});
