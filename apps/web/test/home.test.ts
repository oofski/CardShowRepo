import { expect, test } from 'vitest';

import type { Listing, Offer, Sale, Waiting } from '../src/api/schema.ts';
import { withAnswer } from '../src/screens/deals/turns.ts';
import {
  copiesHref,
  copiesText,
  isSameCopy,
  marketText,
  moveOf,
} from '../src/screens/home/moves.ts';
import {
  boothFor,
  inLine,
  nextChange,
  pickShow,
  showNameOf,
  showNow,
} from '../src/screens/home/show-now.ts';
import { numberIn, numberOf } from '../src/text/card-name.ts';
import { isRunning, listWaits, restText, shortTitle } from '../src/screens/home/waits.ts';

// What the first page says about offers, prices and shows, without a browser.

const NOW = Date.UTC(2026, 0, 3, 20, 0);
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const DAY = 24 * 60;

// Only what the page looks at.
const offer = (id: string, change: Partial<Offer> = {}) =>
  ({
    id,
    you: 'buyer',
    channel: 'booth',
    status: 'open',
    inCollection: false,
    isYourTurn: true,
    expiresAt: at(30),
    hold: null,
    sale: null,
    ...change,
  }) as Offer;
const held = (minutes: number | null, change: Partial<Offer> = {}): Partial<Offer> => ({
  status: 'accepted',
  isYourTurn: false,
  hold: {
    id: 'h',
    isActive: true,
    expiresAt: minutes === null ? null : at(minutes),
    endedBecause: null,
  },
  ...change,
});
const thread = (id: string) => ({ id }) as Waiting['threads'][number];
const waiting = (change: Partial<Waiting>) => ({ offers: [], sales: [], threads: [], ...change });

test('what ends first stands on top, and a message after all that ends within a day', () => {
  const list = listWaits(
    waiting({
      offers: [
        offer('in 6 days', { you: 'seller', inCollection: true, ...held(6 * DAY) }),
        offer('in 18 min', held(18)),
        offer('in 6 min', { expiresAt: at(6) }),
        offer('in a day', { you: 'seller', inCollection: true, expiresAt: at(DAY) }),
        offer('in a day and a minute', {
          you: 'seller',
          inCollection: true,
          expiresAt: at(DAY + 1),
        }),
      ],
      sales: [{ id: 'sent back in 3 days', dueAt: at(3 * DAY) } as Sale],
      threads: [thread('new message'), thread('older message')],
    }),
    NOW,
    true,
  );
  expect(list.map(({ id }) => id)).toEqual([
    'in 6 min',
    'in 18 min',
    'in a day',
    'new message',
    'older message',
    'in a day and a minute',
    'sent back in 3 days',
    'in 6 days',
  ]);
});

const failed = {
  id: 's',
  state: 'reserved',
  paymentState: 'failed',
  payBy: at(20),
  problem: 'declined',
} as const;
test.each<[string, Partial<Offer>, string, string | null]>([
  ['the seller has countered', {}, 'counter', at(30)],
  ['the seller has countered online', { channel: 'online' }, 'counter', at(30)],
  ['the card is on hold at a booth', held(18), 'hold', at(18)],
  ['it is on hold until it is paid', held(null), 'hold', null],
  ['it is on hold from a collection', held(DAY, { inCollection: true }), 'shown', at(DAY)],
  ['the payment has not worked', held(null, { channel: 'online', sale: failed }), 'pay', at(20)],
  ['somebody offers for an own card', { you: 'seller', inCollection: true }, 'offer', at(30)],
  [
    'both have agreed on an own card',
    held(DAY, { you: 'seller', inCollection: true }),
    'done',
    at(DAY),
  ],
])('%s', (_what, change, kind, ends) => {
  const [first] = listWaits(waiting({ offers: [offer('it', change)] }), NOW, true);
  expect(first).toMatchObject({ kind, ends });
});

test('nobody is asked to buy online while nobody can pay', () => {
  const offers = [offer('it', { channel: 'online' })];
  expect(listWaits(waiting({ offers }), NOW, false)[0]?.kind).toBe('stuck');
  expect(listWaits(waiting({ offers }), NOW, true)[0]?.kind).toBe('counter');
});

test('the page looks again by itself only while something runs at a booth', () => {
  const none = { count: 0, offers: [] };
  const own = { count: 1, offers: [offer('mine', { isYourTurn: false })] };
  expect(isRunning({ offers: [], theirs: none })).toBe(false);
  expect(isRunning({ offers: [offer('it')], theirs: none })).toBe(true);
  expect(isRunning({ offers: [offer('it', held(18))], theirs: none })).toBe(true);
  expect(isRunning({ offers: [], theirs: own })).toBe(true);
  expect(isRunning({ offers: [offer('it', { inCollection: true })], theirs: none })).toBe(false);
  expect(isRunning({ offers: [offer('it', { channel: 'online' })], theirs: none })).toBe(false);
});

test('what somebody has answered is in the list at once, before it is loaded again', () => {
  const known = {
    count: 3,
    offers: [offer('asked'), offer('held', held(18))],
    sales: [],
    threads: [thread('new')],
    theirs: { count: 1, offers: [offer('mine', { isYourTurn: false })] },
    inShop: 0,
    shows: [],
  } satisfies Waiting;
  const ids = (list: readonly Offer[]) => list.map(({ id }) => id);
  // A yes at a booth: the card is on hold for them now, and waits for them still.
  const yes = withAnswer(known, 'asked', offer('asked', held(30)));
  expect([yes.count, ids(yes.offers), yes.theirs.count]).toEqual([3, ['held', 'asked'], 1]);
  expect(listWaits(yes, NOW, false).map(({ kind }) => kind)).toEqual(['hold', 'hold', 'message']);
  // The owner of a card in a collection says yes, and then has to say when it is done.
  const own = { you: 'seller', inCollection: true } as const;
  const shown = withAnswer(known, 'asked', offer('asked', held(DAY, own)));
  expect([shown.count, ids(shown.offers)]).toEqual([3, ['held', 'asked']]);
  // Another price is a new offer, and now the other side has to answer.
  const other = withAnswer(known, 'asked', offer('answer', { isYourTurn: false }));
  expect([other.count, ids(other.offers)]).toEqual([2, ['held']]);
  expect([other.theirs.count, ids(other.theirs.offers)]).toEqual([2, ['mine', 'answer']]);
  // A no.
  const no = withAnswer(known, 'asked', offer('asked', { status: 'declined', isYourTurn: false }));
  expect([no.count, ids(no.offers), no.theirs.count]).toEqual([2, ['held'], 1]);
  // One that is not in it changes nothing, for example that of a shop.
  expect(withAnswer(known, 'shop', offer('shop', { status: 'declined' }))).toBe(known);
});

test.each([
  [0, 0, undefined],
  [0, 1, 'Waiting on 1 answer'],
  [0, 2, 'Waiting on 2 answers'],
  [2, 0, '2 more'],
  [2, 1, '2 more, and your offer'],
  [7, 2, '7 more, and your 2 offers'],
  [-1, 2, 'Waiting on 2 answers'], // one has ended by the clock of this phone, and not yet in the answer
])('%i more and %i own offers: %s', (more, own, text) => {
  expect(restText(more, own)).toBe(text);
});

test.each([
  ['2023 Donruss Optic Bryce Young Pink #311, PSA 10', 'Donruss Optic Bryce Young Pink', '#311'],
  ['2024-25 Panini Prizm Marcus Vale RC #12 22/50, BGS 9.5', 'Panini Prizm Marcus Vale RC', '#12'],
  ['1952 Topps Mickey Mantle, PSA', 'Topps Mickey Mantle', '1952'], // the year, as numberOf() says it
  ['2025 Topps Living LeBron James #SSV-AE', 'Topps Living LeBron James', '#SSV-AE'],
  ['1986', '1986', undefined],
])('the name in %j', (title, name, number) => {
  expect(shortTitle(title)).toBe(name);
  expect(numberIn(title)).toBe(number);
});

// ---- Prices ----

const listing = (cents: number | null, change: Partial<Listing> = {}) =>
  ({
    id: 'i',
    price: { state: cents === null ? 'ask' : 'amount', cents },
    isOnHold: false,
    card: { id: 'c', cardNumber: '311', year: '2023' },
    sealedProduct: null,
    slab: { grader: 'PSA', grade: '10' },
    ...change,
  }) as Listing;

test.each<[string, number | null, Listing | null, string | undefined, string | undefined]>([
  ['cheaper', 27_500, listing(25_000), 'down', 'Down from $275'],
  ['dearer', 4_000, listing(4_400), 'up', 'Up from $40'],
  ['the same', 4_000, listing(4_000), 'same', 'Same price'],
  ['a cent less', 4_050, listing(4_049), 'down', 'Down from $40.50'],
  ['nobody knows what it was', null, listing(4_000), undefined, undefined],
  ['it has no price now', 4_000, listing(null), undefined, undefined],
  [
    'coming soon again',
    4_000,
    listing(null, { price: { state: 'coming_soon', cents: null } }),
    undefined,
    undefined,
  ],
  ['somebody has it on hold', 4_000, listing(3_000, { isOnHold: true }), 'taken', 'On hold'],
  ['it is gone', 4_000, null, undefined, undefined],
])('what has become of a price: %s', (_what, firstPriceCents, now, kind, text) => {
  const move = moveOf({ firstPriceCents, listing: now });
  expect(move?.kind).toBe(kind);
  expect(move?.text).toBe(text);
});

test('what is on hold for this person says so, whatever it cost', () => {
  const theirs = moveOf(
    { firstPriceCents: 4_000, listing: listing(3_000, { isOnHold: true }) },
    true,
  );
  expect(theirs?.text).toBe('On hold for you');
});

test('the market of a card in one line, with a bid only while people can pay online', () => {
  const market = { copies: 3, lowestCents: 4_200, highestBidCents: 3_700 };
  expect(marketText(market, true)).toBe('3 for sale from $42, high bid $37');
  expect(marketText(market, false)).toBe('3 for sale from $42');
  expect(marketText({ ...market, copies: 0, lowestCents: null }, true)).toBe('High bid $37');
  expect(marketText({ copies: 0, lowestCents: null, highestBidCents: null }, true)).toBe('');
  // Without a slab nobody knows in which condition the others are.
  expect(marketText({ copies: 2, lowestCents: null, highestBidCents: null }, true)).toBe(
    '2 for sale',
  );
  expect(copiesText({ copies: 2, lowestCents: null, highestBidCents: null })).toBe('2');
  expect(copiesText(market)).toBe('3 from $42');
  expect(marketText(null, true)).toBe('');
});

test('the way to all copies, and the number that stands where a photo is missing', () => {
  expect(copiesHref(listing(1))).toBe('/cards/c?grader=PSA&grade=10');
  expect(copiesHref(listing(1, { slab: { grader: 'PSA', grade: null } }))).toBe(
    '/cards/c?grader=PSA',
  );
  expect(copiesHref(listing(1, { slab: null }))).toBe('/cards/c?raw=true');
  const box = { id: 'b', year: '2001' } as Listing['sealedProduct'];
  expect(copiesHref(listing(1, { card: null, sealedProduct: box }))).toBe('/boxes/b');
  expect(numberOf(listing(1))).toBe('#311');
  const noNumber = { id: 'c', cardNumber: '', year: '1888' } as Listing['card'];
  expect(numberOf(listing(1, { card: noNumber }))).toBe('1888');
  expect(numberOf(listing(1, { card: null, sealedProduct: box }))).toBe('2001');
});

test('two copies are the same in the same grade only', () => {
  expect(isSameCopy(listing(1), listing(2))).toBe(true);
  expect(isSameCopy(listing(1), listing(1, { slab: null }))).toBe(false);
  expect(isSameCopy(listing(1), listing(1, { slab: { grader: 'PSA', grade: '9' } }))).toBe(false);
  const boxes = listing(1, { card: null });
  expect(isSameCopy(boxes, boxes)).toBe(false);
});

// ---- The show ----

const day = (date: string, from: string, to: string) => ({
  date,
  opens: '10:00',
  closes: '18:00',
  opensAt: from,
  closesAt: to,
});
/** Saturday and Sunday from 10 to 6 in Chicago, which is 6 hours behind UTC. */
const show = {
  timeZone: 'America/Chicago',
  days: [
    day('2026-01-03', '2026-01-03T16:00:00Z', '2026-01-04T00:00:00Z'),
    day('2026-01-04', '2026-01-04T16:00:00Z', '2026-01-05T00:00:00Z'),
  ],
};
test.each([
  ['2025-12-30T12:00:00Z', false, false, 'Sat, Jan 3'],
  ['2026-01-03T05:00:00Z', false, false, 'Opens tomorrow at 10:00 AM'], // still Friday there
  ['2026-01-03T14:00:00Z', false, false, 'Opens today at 10:00 AM'],
  ['2026-01-03T16:00:00Z', true, true, 'Open until 6:00 PM'],
  ['2026-01-04T03:00:00Z', true, false, 'Closed, opens tomorrow at 10:00 AM'],
  ['2026-01-04T12:00:00Z', true, false, 'Closed, opens today at 10:00 AM'],
  ['2026-01-04T23:59:00Z', true, true, 'Open until 6:00 PM'],
  ['2026-01-05T00:00:00Z', false, false, 'Over'],
])('a show at %s', (moment, isOn, isOpen, text) => {
  expect(showNow({ ...show, isOn }, Date.parse(moment))).toEqual({ isOpen, text });
});

test.each([
  ['before it opens', '2026-01-03T15:50:00Z', '2026-01-03T16:00:00Z'],
  [
    'before a quarter of an hour, because a day begins at one',
    '2026-01-03T05:50:00Z',
    '2026-01-03T06:00:00Z',
  ],
  ['long before', '2025-12-30T12:01:00Z', '2025-12-30T12:15:00Z'],
  ['while it is open', '2026-01-03T23:59:30Z', '2026-01-04T00:00:00Z'],
  ['right when it closes', '2026-01-04T00:00:00Z', '2026-01-04T00:15:00Z'],
])('the words about a show are looked at again: %s', (_what, moment, next) => {
  expect(new Date(nextChange(show, Date.parse(moment))).toISOString()).toBe(
    new Date(next).toISOString(),
  );
});

test('doors that open or close between two quarters count as well', () => {
  const odd = { days: [day('2026-01-03', '2026-01-03T16:07:00Z', '2026-01-04T00:20:00Z')] };
  expect(nextChange(odd, Date.parse('2026-01-03T16:01:00Z'))).toBe(
    Date.parse('2026-01-03T16:07:00Z'),
  );
  expect(nextChange(odd, Date.parse('2026-01-04T00:16:00Z'))).toBe(
    Date.parse('2026-01-04T00:20:00Z'),
  );
});

test('a booth is one of the show where the phone is, and otherwise it has the name of its show', () => {
  const booth = (id: string, showId: string) => ({
    id,
    show: { id: showId, name: `Show ${showId}` },
  });
  const [atA, atB] = [booth('14', 'a'), booth('31', 'b')];
  const here = { id: 'b', isOn: true };
  expect(boothFor([atA, atB], here)).toBe(atB);
  expect(showNameOf(atB, here)).toBeUndefined();
  // At this show the card is not, and the number of the other one would lead to a wrong booth.
  expect(boothFor([atA], here)).toBeUndefined();
  expect(showNameOf(atA, here)).toBe('Show a');
  // Nobody has said at which one they are, or the next show has not begun.
  for (const nowhere of [undefined, { id: 'next', isOn: false }]) {
    expect(boothFor([atA, atB], nowhere)).toBe(atA);
    expect(showNameOf(atA, nowhere)).toBe('Show a');
  }
  expect(boothFor([], here)).toBeUndefined();
});

test('in the middle of a line only a day keeps its capital letter', () => {
  expect(inLine('Open until 6:00 PM')).toBe('open until 6:00 PM');
  expect(inLine('Closed, opens tomorrow at 10:00 AM')).toBe('closed, opens tomorrow at 10:00 AM');
  expect(inLine('Sat, Jan 3')).toBe('Sat, Jan 3');
});

test('the page speaks of the show where the phone is, or asks when several are on', () => {
  const [a, b, next, off] = [
    { id: 'a', isOn: true, isCancelled: false },
    { id: 'b', isOn: true, isCancelled: false },
    { id: 'next', isOn: false, isCancelled: false },
    { id: 'off', isOn: false, isCancelled: true },
  ];
  expect(pickShow([a, next], undefined)).toEqual({ show: a, several: 0 });
  expect(pickShow([a, b, next], 'b')).toEqual({ show: b, several: 0 });
  expect(pickShow([a, b, next], undefined)).toEqual({ show: undefined, several: 2 });
  expect(pickShow([off, next], 'a')).toEqual({ show: next, several: 0 });
  expect(pickShow([off], undefined)).toEqual({ show: undefined, several: 0 });
});
