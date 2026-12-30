import { expect, test } from 'vitest';

import type { BidForSeller, Offer } from '../src/api/schema.ts';
import type { Hold, Item, Table } from '../src/offline/copy.ts';
import type { SaleEntry } from '../src/offline/entries.ts';
import { withReplaced } from '../src/screens/deals/turns.ts';
import { haveOf, leadFor, type Wanted } from '../src/screens/home/have.ts';
import {
  boothsOf,
  holdOn,
  type Lately,
  onPhone,
  quietText,
  readDays,
  shareOf,
  stockOfShop,
  toAnswer,
} from '../src/screens/home/shop-day.ts';
import type { Line } from '../src/screens/stock/stock.ts';

// What the first page of a seller says about offers, cards, booths and money, without a browser.

const NOW = Date.UTC(2026, 11, 31, 4, 30); // Dec 30, 10:30 PM in Chicago
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

// Only what the page looks at.
const offer = (id: string, change: Partial<Offer> = {}) =>
  ({
    id,
    you: 'seller',
    channel: 'booth',
    status: 'open',
    inCollection: false,
    isYourTurn: true,
    amountCents: 8_000,
    expiresAt: at(0.5),
    hold: null,
    sale: null,
    itemId: `item-${id}`,
    ...change,
  }) as Offer;
const HELD: Partial<Offer> = {
  status: 'accepted',
  isYourTurn: false,
  hold: { id: 'h', isActive: true, expiresAt: at(0.4), endedBecause: null },
};
const about = { now: NOW, payments: false };

test('the offers that wait: only those that this shop can answer now, what ends first at the top', () => {
  const offers = [
    offer('late', { expiresAt: at(0.4) }),
    offer('asked', { isYourTurn: false }),
    offer('soon', { expiresAt: at(0.1) }),
    offer('over', { expiresAt: at(-0.1) }),
    offer('held', HELD),
    offer('online', { channel: 'online', expiresAt: at(0.2) }),
  ];
  const ids = (payments: boolean) => toAnswer(offers, { now: NOW, payments }).map(({ id }) => id);
  // One that began online can only end while nobody can pay online.
  expect(ids(false)).toEqual(['soon', 'late']);
  expect(ids(true)).toEqual(['soon', 'online', 'late']);
});

test.each([
  [[], undefined],
  [[offer('a')], undefined],
  [[offer('a', HELD)], '1 on hold'],
  [[offer('a', { isYourTurn: false })], 'Waiting on 1 answer'],
  [
    [offer('a', HELD), offer('b', HELD), offer('c', { isYourTurn: false })],
    '2 on hold, waiting on 1 answer',
  ],
  // One that has run out waits for nobody.
  [[offer('a', { isYourTurn: false, expiresAt: at(-1) })], undefined],
])('what else goes on is one line: %#', (offers, text) => {
  expect(quietText(offers, about)).toBe(text);
});

test('an answer takes the place of the offer at once, and one that is over is gone', () => {
  const [a, b] = [offer('a'), offer('b')];
  const accepted = offer('a', HELD);
  expect(withReplaced([a, b], 'a', accepted)).toEqual([accepted, b]);
  expect(withReplaced([a, b], 'a', offer('a', { status: 'declined', isYourTurn: false }))).toEqual([
    b,
  ]);
  const counter = offer('c', { parentOfferId: 'a', isYourTurn: false });
  expect(withReplaced([a, b], 'a', counter)).toEqual([counter, b]);
  expect(withReplaced([b], 'a', counter)).toEqual([b]); // it was gone already
});

const item = (change: object = {}) =>
  ({
    id: 'i',
    visibility: 'live',
    removal: null,
    saleState: 'available',
    priceCents: 8_800,
    ships: false,
    serial: null,
    slab: { grader: 'PSA', grade: '10', certNumber: '1' },
    card: null,
    sealedProduct: null,
    photos: [],
    ...change,
  }) as unknown as Item;
const line = (change: object = {}, more: Partial<Line> = {}) => {
  const one = item(change);
  return { id: one.id, item: one, priceCents: one.priceCents, ...more } as Line;
};

test('cards for sale are those that somebody can buy, and "Ask me" is counted next to the sum', () => {
  const lines = [
    line({ id: 'a' }),
    line({ id: 'b', visibility: 'next_show', priceCents: 1_200 }),
    line({ id: 'c', priceCents: null }),
    line({ id: 'd', visibility: 'teaser' }),
    line({ id: 'e', visibility: 'private' }),
    line({ id: 'f', removal: { reason: 'fake' } }), // we have taken it down
    line({ id: 'g' }, { sale: { kind: 'sale' } as SaleEntry }), // sold on this phone, and not sent yet
    { id: 'h', priceCents: 500 } as Line, // not sent yet, so nobody sees it
  ];
  const { forSale, ...rest } = stockOfShop(lines);
  expect(forSale.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  expect(rest).toEqual({ askCents: 10_000, withoutPrice: 1, hidden: 4 });
  expect(stockOfShop([])).toEqual({ forSale: [], askCents: 0, withoutPrice: 0, hidden: 0 });
});

test('a card on hold: the offers decide, and the copy on the phone only when it is newer or alone', () => {
  const held = offer('new', { ...HELD, itemId: 'i' });
  const known = { ...offer('old', HELD), itemId: 'i' } as Hold;
  const copy = { holds: [known], loadedAt: NOW - 60_000 };
  const at = (all: Offer[] | undefined, isHeld: boolean, from = copy, when = NOW) =>
    holdOn({ id: 'i', isHeld }, { all, at: NOW }, from, when);
  // Accepted a moment ago, and the copy does not know it yet.
  expect(at([offer('x'), held], false)).toBe(held);
  // Let go a moment ago, and the copy still has it.
  expect(at([], true)).toBeUndefined();
  expect(at([{ ...held, hold: { id: 'h', isActive: false } } as Offer], true)).toBeUndefined();
  // The offers did not come, so what the phone knows counts.
  expect(at(undefined, true)).toBe(known);
  expect(at(undefined, true, { ...copy, holds: [] })).toBeNull();
  expect(at(undefined, false)).toBeUndefined();
  // A colleague has said yes since the page has asked for the offers.
  expect(at([], true, { ...copy, loadedAt: NOW + 1 })).toBe(known);
  // Without a connection nobody says that the time is over.
  expect(at([held], false, copy, NOW + HOUR)).toBeUndefined();
  expect(at([offer('new', { ...HELD, itemId: 'other' })], false)).toBeUndefined();
});

const table = (id: string, from: number, to: number, change: Partial<Table> = {}) =>
  ({
    id: `booth-${id}`,
    status: 'confirmed',
    tableNumber: '214',
    show: { id, name: id, startsAt: at(from), endsAt: at(to), isOn: false, isCancelled: false },
    ...change,
  }) as unknown as Table;

test('the booth is the one of the show that is on, or else the next one', () => {
  const [over, on, next] = [table('over', -30, -20), table('on', -2, 5), table('next', 90, 99)];
  const ids = (tables: Table[], chosen?: string) => {
    const { booth, several } = boothsOf(tables, chosen, NOW);
    return [booth?.id, booth?.show.isOn, several.map(({ id }) => id)];
  };
  expect(ids([next, over, on])).toEqual(['booth-on', true, []]);
  expect(ids([next, over])).toEqual(['booth-next', false, []]);
  expect(ids([over])).toEqual([undefined, undefined, []]);
  // Two at once, and nobody has said at which one this phone is.
  const second = table('second', -1, 5);
  expect(ids([on, second])).toEqual([undefined, undefined, ['booth-on', 'booth-second']]);
  expect(ids([on, second], 'second')).toEqual(['booth-second', true, []]);
  const refused = { status: 'refused' } as const;
  expect(ids([table('on', -2, 5, refused), next])).toEqual(['booth-next', false, []]);
});

const lately = (...cents: number[]): Lately => ({
  currency: 'USD',
  timeZone: 'America/Chicago',
  days: cents.map((revenueCents, index) => ({
    date: `2026-12-${31 - cents.length + index}`,
    count: revenueCents > 0 ? 2 : 0,
    revenueCents,
  })),
});

test('money of today is only that of today, on the clock of the seller', () => {
  const answer = lately(42_000, 38_000, 0, 91_000, 76_000, 110_500, 124_000);
  const { today, count, sumCents, days } = readDays(answer, NOW);
  expect(today).toEqual({ date: '2026-12-30', count: 2, revenueCents: 124_000 });
  expect([count, sumCents]).toEqual([12, 481_500]);
  expect(days.map(({ name }) => name)).toEqual(['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Today']);
  // After midnight nobody may read yesterday's money as that of today, however old the answer is.
  const later = readDays(answer, NOW + 2 * HOUR);
  expect(later.today).toBeUndefined();
  expect(later.days.at(-1)?.name).toBe('Wed');
});

test('a small day is still there, and one without a sale is not', () => {
  expect(shareOf(124_000, 124_000)).toBe(1);
  expect(shareOf(62_000, 124_000)).toBe(0.5);
  expect(shareOf(0, 124_000)).toBe(0);
  expect(shareOf(0, 0)).toBe(0);
});

test('what this phone has sold today and not sent yet', () => {
  const sale = (change: object) =>
    ({ kind: 'sale', state: 'waiting', sellerId: 's', madeAt: at(-1), ...change }) as SaleEntry;
  const all = [
    sale({}),
    sale({ state: 'stuck' }),
    sale({ state: 'done' }), // the API has it
    sale({ sellerId: 'other' }),
    { ...sale({}), kind: 'photo' } as unknown as SaleEntry,
  ];
  expect(onPhone(all, 's')).toBe(2);
});

const card = (id: string, player: string) => ({
  id,
  sport: 'football',
  brand: 'Donruss',
  year: '2023',
  setName: 'Optic',
  insertName: '',
  cardNumber: '311',
  variation: '',
  parallel: '',
  player,
});
const PSA_10 = { grader: 'PSA', grade: '10' };
const wanted = (id: string, wantedBy: number, change: object = {}) =>
  ({
    wantedBy,
    listing: { card: card(id, `Player ${id}`), sealedProduct: null, slab: PSA_10 },
    lowestCents: 9_000,
    highestBidCents: null,
    ...change,
  }) as unknown as Wanted;

test('you have what people want: the same card in the same grade, what most people want first', () => {
  const own = (id: string, change: object = {}) =>
    item({ id: `own-${id}`, card: card(id, `Player ${id}`), ...change });
  const list = [wanted('a', 20), wanted('b', 50), wanted('c', 30), wanted('d', 10)];
  const have = haveOf(
    list,
    [
      own('a', { id: 'dear', priceCents: 9_500 }),
      own('a', { id: 'cheap', priceCents: 8_800 }),
      own('b', { visibility: 'private' }),
      own('c', { slab: { grader: 'PSA', grade: '9', certNumber: null } }), // another grade
      own('d', { priceCents: null }),
    ],
    about,
  );
  expect(
    have.map(({ wanted: { wantedBy }, item: { id }, price }) => [wantedBy, id, price]),
  ).toEqual([
    [50, 'own-b', undefined], // nobody can buy it yet
    [20, 'cheap', { state: 'amount', cents: 8_800 }],
    [10, 'own-d', { state: 'ask', cents: null }],
  ]);
  expect(have[1]?.mine.map(({ id }) => id)).toEqual(['cheap', 'dear']);
  // The same card twice, from the lists of two sports.
  expect(haveOf([...list, wanted('a', 20)], [own('a')], about)).toHaveLength(1);
  expect(haveOf(list, [], about)).toEqual([]);
});

test('what a row leads to is only about its own card, however much somebody bids for another one', () => {
  const own = (id: string) =>
    item({ id: `own-${id}`, card: card(id, `Player ${id}`), ships: true });
  const [a, b] = haveOf([wanted('a', 50), wanted('b', 20)], [own('a'), own('b')], about);
  const bid = (id: string, amountCents: number, refusal: string | null = null) =>
    ({ id, amountCents, items: [{ id: `own-${id}`, refusal }] }) as unknown as BidForSeller;
  const bids = [bid('a', 7_800), bid('b', 1_900)];
  const online = { now: NOW, payments: true };
  if (a === undefined || b === undefined) throw new Error('Both are wanted');
  expect(leadFor(a, [], bids, online)).toEqual({ what: 'sell', bid: bids[0] });
  expect(leadFor(b, [], bids, online)).toEqual({ what: 'sell', bid: bids[1] });
  // A bid that none of them can go to, and one for a card that this shop does not show here.
  expect(leadFor(b, [], [bid('a', 7_800), bid('b', 1_900, 'above_price')], online).what).toBe(
    'market',
  );
  expect(leadFor(b, [], [bid('a', 7_800)], online).what).toBe('market');
  // An offer goes first when it is as much, and it is the best one for this card.
  const offers = [
    offer('x', { itemId: 'own-b', amountCents: 1_900 }),
    offer('y', { itemId: 'own-b', amountCents: 1_700 }),
    offer('z', { itemId: 'own-a', amountCents: 9_900 }),
  ];
  expect(leadFor(b, offers, bids, online)).toEqual({ what: 'accept', offer: offers[0] });
  expect(leadFor(b, offers.slice(1), bids, online)).toEqual({ what: 'sell', bid: bids[1] });
  // While nobody can pay online there are no bids.
  expect(leadFor(b, [], bids, about).what).toBe('market');
  expect(leadFor(b, offers, bids, about)).toEqual({ what: 'accept', offer: offers[0] });
});
