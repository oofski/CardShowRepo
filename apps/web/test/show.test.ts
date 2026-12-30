import { expect, test } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import type { Listing, Offer } from '../src/api/schema.ts';
import { findBooths } from '../src/screens/browse/find-table.ts';
import { showNow } from '../src/screens/home/show-now.ts';
import { calendarFile, calendarHref } from '../src/screens/show/calendar.ts';
import { closesIn, daysUntil } from '../src/screens/show/day.ts';
import { handleOnSign } from '../src/screens/show/sign.ts';
import { listStops, type Marks, toGo, whatIsAt, whyText } from '../src/screens/show/walk.ts';

// What Show mode says without a browser: the order of the walk, who stands at a number, and what the code on a sign means.

const NOW = Date.UTC(2026, 0, 3, 20, 0);
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const SHOW = 'the-show';
type Booth = Answer<'GET /v1/shows/{showId}/booths'>['booths'][number];
type Listed = Answer<'GET /v1/shows/{showId}/mine'>['cards'][number];

const placeOf = (tableNumber: string | null, showId = SHOW) => ({
  id: `booth-${tableNumber}`,
  tableNumber,
  isConfirmed: true,
  show: { id: showId },
});
const booth = (tableNumber: string | null, displayName = `Shop ${tableNumber}`): Booth => ({
  id: `booth-${tableNumber}`,
  tableNumber,
  isConfirmed: true,
  seller: { handle: displayName.toLowerCase().replaceAll(/\W/g, '_'), displayName },
  itemCount: 12,
});
/** Only what the page looks at. */
const card = (id: string, tableNumber: string | null, change: Partial<Listed> = {}): Listed => ({
  followId: `follow-${id}`,
  wantIds: [],
  maxPriceCents: null,
  listing: {
    id,
    seller: { handle: `s${tableNumber}`, displayName: `Shop ${tableNumber}` },
    price: { state: 'amount', cents: 4_400 },
    // It can be at the next show as well, and there it has another number.
    booths: [placeOf('999', 'another show'), placeOf(tableNumber)],
  } as unknown as Listing,
  ...change,
});
const offer = (
  id: string,
  itemId: string,
  tableNumber: string | null,
  change: Partial<Offer> = {},
) =>
  ({
    id,
    itemId,
    you: 'buyer',
    channel: 'booth',
    status: 'open',
    inCollection: false,
    isYourTurn: true,
    amountCents: 8_000,
    expiresAt: at(30),
    hold: null,
    sale: null,
    other: { handle: `s${tableNumber}`, displayName: `Shop ${tableNumber}`, rating: null },
    booth: placeOf(tableNumber),
    ...change,
  }) as Offer;
const held = (minutes: number, isActive = true): Partial<Offer> => ({
  status: 'accepted',
  isYourTurn: false,
  hold: { id: 'h', isActive, expiresAt: at(minutes), endedBecause: null },
});
const walk = (
  cards: Listed[],
  offers: Offer[] = [],
  {
    marks = {},
    holds = [],
    booths = [],
    payments = false,
  }: { marks?: Marks; holds?: Offer[]; booths?: Booth[]; payments?: boolean } = {},
) => listStops({ showId: SHOW, list: { cards, holds }, offers, booths, marks, payments, now: NOW });
const numbers = (stops: { tableNumber: string | null }[]) => stops.map((one) => one.tableNumber);

test('where a clock runs one goes first, and then by number as people read it', () => {
  const { open, done } = walk(
    [card('a', null), card('b', '214'), card('c', '14'), card('d', '7'), card('e', 'Lobby')],
    [offer('counter', 'x', '22', { expiresAt: at(6) }), offer('hold', 'd', '7', held(18))],
  );
  expect(numbers(open)).toEqual(['22', '7', '14', '214', 'Lobby', null]);
  expect(done).toEqual([]);
  expect(open[0]?.cards[0]).toMatchObject({ kind: 'counter', ends: at(6), listing: undefined });
  // An offer that waits for the seller is no reason to go there first.
  const own = offer('own', 'b', '214', { isYourTurn: false, expiresAt: at(3) });
  expect(numbers(walk([card('b', '214'), card('c', '14')], [own]).open)).toEqual(['14', '214']);
});

test('a card is there once, with what is most urgent about it', () => {
  const both = card('a', '31', { wantIds: ['w'], maxPriceCents: 75_000 });
  expect(walk([both]).open[0]?.cards.map(({ kind }) => kind)).toEqual(['listed']);
  const [stop] = walk(
    [card('c', '31'), both, card('b', '31')],
    [offer('hold', 'b', '31', held(18)), offer('own', 'a', '31', { isYourTurn: false })],
  ).open;
  // What runs out stands first, whatever the API has put first, and then what they have offered for.
  expect(stop?.cards.map(({ id, kind }) => [id, kind])).toEqual([
    ['b', 'hold'],
    ['a', 'offered'],
    ['c', 'listed'],
  ]);
});

test('only what is about this show and about a booth is in the walk', () => {
  const others = [
    offer('elsewhere', 'a', '7', { booth: placeOf('7', 'another show') as Offer['booth'] }),
    offer('two shows', 'b', '7', { booth: null }),
    offer('online', 'c', '7', { channel: 'online' }),
    offer('collection', 'd', '7', { inCollection: true }),
    offer('of my shop', 'e', '7', { you: 'seller' }),
    offer('over', 'f', '7', held(18, false)),
    offer('late', 'g', '7', held(-1)),
    offer('answered', 'h', '7', { status: 'declined' }),
  ];
  expect(walk([], others).open).toEqual([]);
});

test('what is on hold comes from both answers, and once', () => {
  const hold = offer('hold', 'a', '7', held(18));
  const { open } = walk([], [hold], { holds: [hold, offer('other', 'b', '9', held(9))] });
  expect(numbers(open)).toEqual(['9', '7']);
  expect(open.flatMap(({ cards }) => cards)).toHaveLength(2);
});

test('what is seen goes to the end by its number, and comes back when a clock begins there', () => {
  const cards = [card('a', '3'), card('b', '14'), card('c', '7')];
  const marks: Marks = { 'booth-14': { is: 'seen', runs: [] }, 'booth-3': { is: 'got', runs: [] } };
  const seen = walk(cards, [], { marks });
  expect(numbers(seen.open)).toEqual(['7']);
  expect(seen.done.map(({ tableNumber, mark }) => [tableNumber, mark])).toEqual([
    ['3', 'got'],
    ['14', 'seen'],
  ]);
  const counter = offer('counter', 'b', '14');
  expect(numbers(walk(cards, [counter], { marks }).open)).toEqual(['14', '7']);
  // They have looked at that one too, and say so once more.
  const again: Marks = { ...marks, 'booth-14': { is: 'seen', runs: ['counter'] } };
  expect(numbers(walk(cards, [counter], { marks: again }).open)).toEqual(['7']);
});

test('a booth that is seen stays at the end when nothing of the list is there any more', () => {
  const marks: Marks = { 'booth-3': { is: 'got', runs: [] }, 'booth-9': { is: 'seen', runs: [] } };
  const { open, done } = walk([card('a', '7')], [], { marks, booths: [booth('3'), booth('7')] });
  expect(numbers(open)).toEqual(['7']);
  // The one at 9 has left the show, so there is nothing to say about it.
  expect(done).toMatchObject([{ tableNumber: '3', shop: 'Shop 3', cards: [], mark: 'got' }]);
});

test('the card that they have got is known, and the others at that booth go on', () => {
  const offers = [offer('one', 'a', '7', held(18)), offer('two', 'b', '7', held(20))];
  const marks: Marks = { 'booth-7': { is: 'got', runs: ['one', 'two'], card: 'a' } };
  expect(walk([], offers, { marks }).done).toMatchObject([{ mark: 'got', got: 'a' }]);
});

test('an offer online is another price than that of the booth, and only while people can pay online', () => {
  const cards = [card('a', '22'), card('b', '22'), card('c', '14')];
  const online = (id: string, itemId: string, change: Partial<Offer> = {}) =>
    offer(id, itemId, '22', { channel: 'online', shippingPaidBy: 'seller', ...change });
  const offers = [
    online('counter', 'b'),
    online('own', 'c', { isYourTurn: false, amountCents: 7_500 }),
    online('sold', 'a', { you: 'seller' }),
  ];
  const { open } = walk(cards, offers, { payments: true });
  // Nobody has to be anywhere for it, so it changes nothing about the way, and no clock of a booth runs.
  expect(numbers(open)).toEqual(['14', '22']);
  expect(open[1]?.cards.map(({ id, kind, ends }) => [id, kind, ends])).toEqual([
    ['b', 'listed', null],
    ['a', 'listed', null],
  ]);
  const texts = open.map(({ cards: all }) => all.map(whyText));
  expect(texts).toEqual([['You offered $75 online'], ['They ask $80 online', undefined]]);
  const withShipping = online('counter', 'c', { shippingPaidBy: 'buyer', shippingCents: 500 });
  const [stop] = walk([card('c', '14')], [withShipping], { payments: true }).open;
  expect(stop?.cards.map(whyText)).toEqual(['They ask $80 online, and $5 for shipping']);
  const off = walk(cards, offers).open.flatMap(({ cards: all }) => all.map(whyText));
  expect(off).toEqual([undefined, undefined, undefined]);
});

const listingAt = (id: string, change: Partial<Listing> = {}) =>
  ({ ...card(id, '7').listing, isOnHold: false, ...change }) as Listing;
const here = (listings: Listing[], next: string | null = null) => ({ listings, next });
test('whoever types a number sees their own cards as in the list, and as the booth has them now', () => {
  const [stop] = walk(
    [card('a', '7'), card('b', '7'), card('c', '7')],
    [offer('counter', 'c', '7', { expiresAt: at(6) }), offer('hold', 'd', '7', held(18))],
  ).open;
  const own = stop?.cards ?? [];
  const price = { state: 'amount', cents: 6_000 } as Listing['price'];
  const now = [
    listingAt('x', { isOnHold: true }),
    listingAt('d', { isOnHold: true }),
    listingAt('a', { price }),
    listingAt('c'),
    listingAt('y'),
  ];
  // Before the booth has answered, the list is all that somebody knows.
  expect(whatIsAt(own, undefined)).toEqual({ own, others: [] });
  const found = whatIsAt(own, here(now));
  // "b" is not there any more. What runs out stands first, with the offer that says its price.
  expect(found.own.map(({ id, kind }) => [id, kind])).toEqual([
    ['c', 'counter'],
    ['d', 'hold'],
    ['a', 'listed'],
  ]);
  expect(found.own[2]?.listing?.price).toEqual(price);
  // What somebody else has on hold comes last, and none of the own cards is there twice.
  expect(found.others.map(({ id }) => id)).toEqual(['y', 'x']);
  // A booth with more cards than that has not said that one is gone.
  expect(whatIsAt(own, here(now, 'more')).own.map(({ id }) => id)).toEqual(['c', 'd', 'a', 'b']);
});

test.each([
  [5, 2, '5 booths to go'],
  [1, 2, '1 booth to go'],
  [0, 2, 'All seen'],
])('%i to go and %i seen: %s', (open, done, text) => {
  expect(toGo(open, done)).toBe(text);
});

test('why a card is in the list', () => {
  const [one] = walk([card('a', '7')]).open[0]?.cards ?? [];
  const why = (change: object) => whyText({ ...(one as NonNullable<typeof one>), ...change });
  expect(why({})).toBeUndefined();
  expect(why({ wantIds: ['w'], maxPriceCents: 75_000 })).toBe('Want list, up to $750');
  expect(why({ wantIds: ['w'] })).toBe('Want list');
  const own = offer('own', 'a', '7', { amountCents: 22_500 });
  expect(why({ kind: 'offered', wantIds: ['w'], offer: own })).toBe('You offered $225');
});

const HALL = [
  booth('3', 'Lot 14 Collectibles'),
  booth('14', 'Second Row Cards'),
  booth('214', 'Halfcourt Cards'),
  booth('13-15', 'Three Tables'),
  booth('214-216', 'Midwest Vintage'),
  booth('Lobby', 'Northside Cards'),
  booth(null, 'Seventh Inning'),
];
test.each([
  // Somebody shares the booth, and the one with only this number comes first.
  ['14', ['14', '13-15'], ['214', '214-216']],
  ['215', ['214-216'], []],
  ['Booth 14', ['14', '13-15'], ['214', '214-216']],
  ['table 214', ['214', '214-216'], []],
  ['1', [], ['14', '214', '13-15', '214-216']],
  ['99', [], []],
  ['lobby', ['Lobby'], []],
  ['cards', [], ['14', '214', 'Lobby']],
  ['row', [], ['14']],
  ['@seventh', [], [null]],
  ['', [], ['3', '14', '214', '13-15', '214-216', 'Lobby', null]],
])('"%s" finds exactly %j, and also %j', (text, exact, others) => {
  const found = findBooths(HALL, text);
  expect(numbers(found.exact)).toEqual(exact);
  expect(numbers(found.others)).toEqual(others);
});
test('a number is looked for in names only when no booth has it', () => {
  // "14" is in the name of booth 3, and says nothing to whoever stands in front of a 14.
  expect(numbers(findBooths(HALL, '14').others)).not.toContain('3');
  expect(numbers(findBooths([booth('3', 'Lot 88 Cards')], '88').others)).toEqual(['3']);
});

const HOSTS = ['cards.example.com', 'pilot.example.net'];
test.each([
  ['https://cards.example.com/sellers/northside_cards', 'northside_cards'],
  ['https://pilot.example.net/sellers/northside', 'northside'],
  ['HTTPS://CARDS.EXAMPLE.COM/sellers/Northside/', 'northside'],
  ['https://cards.example.com/sellers/northside?from=sign', 'northside'],
  // Nothing of these may be opened, shown or sent.
  ['https://cards.example.com.thief.example/sellers/northside', undefined],
  ['https://thief.example/sellers/northside', undefined],
  ['https://cards.example.com:8443/sellers/northside', undefined],
  ['https://cards.example.com/sellers/northside/reviews', undefined],
  ['https://cards.example.com/sellers/%2e%2e', undefined],
  ['https://cards.example.com/items/northside', undefined],
  ['https://www.psacard.com/cert/41852963', undefined],
  ['javascript:alert(1)//cards.example.com/sellers/northside', undefined],
  ['ftp://cards.example.com/sellers/northside', undefined],
  ['WIFI:T:WPA;S:Hall;P:hidden-word;;', undefined],
  ['41852963', undefined],
  ['', undefined],
])('the code "%s" is the shop %s', (text, handle) => {
  expect(handleOnSign(text, HOSTS)).toBe(handle);
});

const day = (
  date: string,
  opensAt: string,
  closesAt: string,
  opens = '10:00',
  closes = '18:00',
) => ({
  date,
  opens,
  closes,
  opensAt,
  closesAt,
});
/** Ten to six in Chicago, on two days. */
const DAYS = [
  day('2026-01-09', '2026-01-09T16:00:00.000Z', '2026-01-10T00:00:00.000Z'),
  day('2026-01-10', '2026-01-10T16:00:00.000Z', '2026-01-11T00:00:00.000Z'),
];
const coming = {
  id: '018f2f7e-0000-7000-8000-000000000001',
  name: 'Fairview Card Show, North; Hall 2',
  venue: 'Fairview Hall',
  city: 'Fairview',
  region: 'TX',
  timeZone: 'America/Chicago',
  website: null,
  startsAt: '2026-01-09T16:00:00.000Z',
  endsAt: '2026-01-11T00:00:00.000Z',
  days: DAYS,
  isOn: false,
  isOver: false,
  isCancelled: false,
  boothCount: 4,
};

test.each([
  ['2025-12-30T18:00:00Z', 'In 10 days'],
  ['2026-01-08T18:00:00Z', 'Tomorrow'],
  // Eight in the evening of the 8th in Chicago is the 9th in London. The show counts by its own clock.
  ['2026-01-09T02:00:00Z', 'Tomorrow'],
  ['2026-01-09T14:00:00Z', 'Today'],
])('at %s it opens: %s', (now, text) => {
  expect(daysUntil(coming, Date.parse(now))).toBe(text);
});

test('in the last hour it says how long it is still open', () => {
  const now = (time: string) => Date.parse(`2026-01-0${time}Z`);
  expect(closesIn(coming, now('9T22:59:00'))).toBeUndefined();
  expect(closesIn(coming, now('9T23:00:00'))).toBe('Closes in 60 min');
  expect(closesIn(coming, now('9T23:20:30'))).toBe('Closes in 40 min');
  expect(closesIn(coming, now('9T23:59:30'))).toBe('Closes in 1 min');
  // In the night between two days it is closed, and that is what it says.
  expect(
    closesIn(coming, now('10T00:00:00'.replace('10T', '9T')) + 24 * 60 * 60_000),
  ).toBeUndefined();
  expect(showNow({ ...coming, isOn: true }, Date.parse('2026-01-10T03:00:00Z')).text).toBe(
    'Closed, opens tomorrow at 10:00 AM',
  );
});

const EARLY = Date.parse('2025-12-30T18:00:00Z');
test.each([
  ['ten days before', '2025-12-30T18:00:00Z', ['-P1D', '-PT2H']],
  // The day before is over by then, and an alarm for it would never ring.
  ['the evening before', '2026-01-09T02:00:00Z', ['-PT2H']],
  ['in the morning', '2026-01-09T13:00:00Z', ['-PT2H']],
  ['an hour before', '2026-01-09T15:00:00Z', ['PT0S']],
])('a reminder that somebody takes %s still rings', (_, now, triggers) => {
  const url = 'https://cards.example.com';
  const lines = calendarFile(coming, url, Date.parse(now)).split('\r\n');
  expect(lines.filter((line) => line.startsWith('TRIGGER'))).toEqual(
    triggers.map((one) => `TRIGGER:${one}`),
  );
  const count = (line: string) => lines.filter((one) => one === line).length;
  expect([count('BEGIN:VALARM'), count('END:VALARM')]).toEqual([triggers.length, triggers.length]);
  expect(count('BEGIN:VEVENT')).toBe(2); // and each day is in it all the same
});

test('the file for the calendar has each day of the show, and rings before the first one', () => {
  const file = calendarFile(coming, 'https://cards.example.com', EARLY);
  expect(file.endsWith('\r\n')).toBe(true);
  const lines = file.replaceAll('\r\n ', '').split('\r\n');
  expect(lines.slice(0, 3)).toEqual([
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Dealt Cards//Shows//EN',
  ]);
  expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(2);
  expect(lines).toContain('DTSTART:20260109T160000Z');
  expect(lines).toContain('DTEND:20260110T000000Z');
  expect(lines).toContain('DTSTART:20260110T160000Z');
  expect(lines).toContain(String.raw`SUMMARY:Fairview Card Show\, North\; Hall 2`);
  expect(lines).toContain(String.raw`LOCATION:Fairview Hall\, Fairview\, TX`);
  expect(lines).toContain(`URL:https://cards.example.com/shows/${coming.id}`);
  expect(lines).toContain(`UID:${coming.id}-2026-01-09@cards.example.com`);
  // A day before, to prepare for it, and before the doors open. Not again for each day.
  expect(lines.filter((line) => line.startsWith('TRIGGER'))).toEqual([
    'TRIGGER:-P1D',
    'TRIGGER:-PT2H',
  ]);
  // No line is longer than 75 bytes, and none is cut inside of a letter.
  const long = calendarFile(
    { ...coming, name: 'Café Ünïcode '.repeat(12) },
    'https://cards.example.com',
    EARLY,
  );
  for (const line of long.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  expect(long.replaceAll('\r\n ', '')).toContain(`SUMMARY:${'Café Ünïcode '.repeat(12).trim()}`);
  expect(decodeURIComponent(calendarHref(coming, 'https://cards.example.com', EARLY))).toBe(
    `data:text/calendar;charset=utf-8,${file}`,
  );
});
