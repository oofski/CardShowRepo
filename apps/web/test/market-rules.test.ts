import { describe, expect, it } from 'vitest';

import type { BidForSeller, Offer } from '../src/api/schema.ts';
import type { Copy } from '../src/offline/copy.ts';
import {
  askedOf,
  asksOf,
  countSince,
  endedBy,
  factsOfAsks,
  figuresOf,
  firstGrade,
  type Group,
  holdsBy,
  isLong,
  leadOf,
  type Listing,
  lowestOfOthers,
  type Mine,
  mineOf,
  moveText,
  othersFor,
  shortList,
  type Slab,
  stockOf,
  toAskAbout,
  waitingElsewhere,
  waitingOf,
  withAsks,
} from '../src/screens/market/rules.ts';

const NOW = Date.parse('2026-12-29T18:00:00Z');
const OFF = { now: NOW, payments: false };
const ON = { now: NOW, payments: true };
const TEN: Slab = { grader: 'PSA', grade: '10' };
const NINE: Slab = { grader: 'PSA', grade: '9' };

const inMinutes = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const booth = (tableNumber: string | null, startsIn = -60): Listing['booths'][number] => ({
  id: `booth ${tableNumber}`,
  tableNumber,
  isConfirmed: true,
  show: {
    id: 'show',
    name: 'Lakeport Card Show',
    startsAt: inMinutes(startsIn),
    endsAt: inMinutes(startsIn + 600),
    timeZone: 'America/Chicago',
  },
});
const amount = (cents: number): Listing['price'] => ({ state: 'amount', cents });
const listing = (id: string, handle: string, values: Partial<Listing> = {}): Listing =>
  ({
    id,
    visibility: 'live',
    card: { id: 'card' },
    sealedProduct: null,
    slab: TEN,
    serial: null,
    price: amount(8_500),
    currency: 'USD',
    ships: false,
    isOnHold: false,
    seller: { handle, displayName: handle.toUpperCase() },
    booths: [booth('22')],
    photo: null,
    ...values,
  }) as Listing;
type Stocked = Copy['items'][number];
const item = (id: string, values: Partial<Stocked> = {}): Stocked =>
  ({
    id,
    sellerId: 'shop',
    card: { id: 'card' },
    sealedProduct: null,
    slab: { ...TEN, certNumber: `cert ${id}`, check: 'not_checked' },
    serial: null,
    priceCents: 8_800,
    visibility: 'private',
    saleState: 'available',
    ships: false,
    removal: null,
    photos: [],
    ...values,
  }) as unknown as Stocked;
const mine = (id: string, values: Partial<Mine> = {}): Mine => ({
  id,
  priceCents: 8_800,
  isForSale: true,
  isComingSoon: false,
  isOnHold: false,
  isSent: false,
  place: 'at Booth 214',
  isLost: false,
  watchers: undefined,
  name: '',
  ...values,
});
const offer = (id: string, values: Partial<Offer> = {}): Offer =>
  ({
    id,
    itemId: 'mine',
    status: 'open',
    channel: 'booth',
    isYourTurn: true,
    amountCents: 8_000,
    expiresAt: inMinutes(5),
    hold: null,
    ...values,
  }) as Offer;
const bid = (
  amountCents: number,
  refusal: BidForSeller['items'][number]['refusal'] = null,
): BidForSeller =>
  ({ id: `bid ${amountCents}`, amountCents, items: [{ id: 'mine', refusal }] }) as BidForSeller;

describe('what leads', () => {
  const lead = (
    {
      copies = [mine('mine')],
      offers = [],
      bids = [],
    }: Partial<{
      copies: Mine[];
      offers: Offer[];
      bids: BidForSeller[];
    }>,
    about = ON,
  ) => leadOf({ mine: copies, offers, bids }, about);

  it('is an offer that is more than the best bid, and the bid when that is more', () => {
    expect(lead({ offers: [offer('a')], bids: [bid(7_800)] })).toMatchObject({
      what: 'accept',
      offer: { id: 'a' },
    });
    expect(lead({ offers: [offer('a')], bids: [bid(8_100), bid(8_200)] })).toMatchObject({
      what: 'sell',
      bid: { amountCents: 8_200 },
    });
    // As much money, and it ends.
    expect(lead({ offers: [offer('a')], bids: [bid(8_000)] }).what).toBe('accept');
  });

  it('is the best offer, and of two the same the one that ends first', () => {
    const offers = [
      offer('late', { expiresAt: inMinutes(9) }),
      offer('soon', { expiresAt: inMinutes(3) }),
      offer('low', { amountCents: 7_000, expiresAt: inMinutes(1) }),
    ];
    expect(lead({ offers })).toMatchObject({ offer: { id: 'soon' } });
    expect(waitingOf(offers, [mine('mine')], ON).map(({ id }) => id)).toEqual([
      'soon',
      'late',
      'low',
    ]);
  });

  it('is never an offer that nobody can say yes to', () => {
    for (const values of [
      { itemId: 'another card' },
      { itemId: null },
      { isYourTurn: false },
      { status: 'countered' as const },
      { expiresAt: inMinutes(-1) },
    ]) {
      expect(lead({ offers: [offer('a', values)] }).what).toBe('price');
    }
    const online = [offer('a', { channel: 'online' })];
    expect(lead({ offers: online }, ON).what).toBe('accept');
    expect(lead({ offers: online }, OFF).what).toBe('price');
  });

  it('knows no bid while nobody can pay online, and none that cannot be taken', () => {
    expect(lead({ bids: [bid(9_000)] }, OFF).what).toBe('price');
    for (const refusal of ['removed', 'on_hold', 'not_sold_online', 'above_price'] as const) {
      expect(lead({ bids: [bid(9_000, refusal)] }).what).toBe('price');
      expect(lead({ bids: [bid(9_000, refusal), bid(7_000)] })).toMatchObject({
        what: 'sell',
        bid: { amountCents: 7_000 },
      });
    }
  });

  it('is the booth while no buyer can find the only ones that are for sale', () => {
    const lost = mine('mine', { place: undefined, isLost: true });
    expect(lead({ copies: [lost] }).what).toBe('booth');
    // The list of the page did not come, or it is too long. That says nothing about the booth.
    expect(lead({ copies: [mine('mine', { place: undefined })] }).what).toBe('price');
    expect(lead({ copies: [lost, mine('other')] }).what).toBe('price');
  });

  it('says that the only one is on hold, and for whom', () => {
    const held = mine('mine', { isOnHold: true });
    const hold = { id: 'hold', isActive: true, expiresAt: inMinutes(18), endedBecause: null };
    const accepted = offer('a', { status: 'accepted', isYourTurn: false, hold });
    expect(lead({ copies: [held], offers: [accepted] })).toMatchObject({
      what: 'held',
      offer: { id: 'a' },
    });
    expect(lead({ copies: [held] })).toEqual({ what: 'held', offer: undefined });
    // Another one is free.
    expect(lead({ copies: [held, mine('other')], offers: [accepted] }).what).toBe('price');
  });

  it('is to put up for sale what only the shop sees, or to list one', () => {
    const hidden = mine('hidden', { isForSale: false, place: undefined });
    expect(lead({ copies: [hidden] })).toMatchObject({ what: 'publish', mine: { id: 'hidden' } });
    expect(lead({ copies: [hidden, mine('mine')] }).what).toBe('price');
    expect(lead({ copies: [] })).toEqual({ what: 'list' });
    expect(lead({ copies: [], bids: [] }, OFF)).toEqual({ what: 'list' });
  });
});

describe('a hold', () => {
  const hold = (isActive: boolean) => ({
    id: 'hold',
    isActive,
    expiresAt: null,
    endedBecause: null,
  });
  const accepted = (itemId: string, isActive = true) =>
    offer(itemId, { itemId, status: 'accepted', isYourTurn: false, hold: hold(isActive) });

  it('is what the offers say, which are asked for again and again', () => {
    const isHeld = holdsBy([accepted('held'), accepted('over', false), offer('open')], 100);
    // A colleague has said yes since the list was loaded, or the time is over since then.
    expect(isHeld('held', false, 50)).toBe(true);
    expect(isHeld('over', true, 50)).toBe(false);
    expect(isHeld('mine', true, 50)).toBe(false);
    // The list is newer: somebody has just said yes.
    expect(isHeld('mine', true, 150)).toBe(true);
    expect(isHeld('mine', false, 150)).toBe(false);
    expect(isHeld('held', false, 150)).toBe(true);
  });

  it('is what the list says while nobody knows the offers', () => {
    expect(holdsBy(undefined, 0)('mine', true, 50)).toBe(true);
    expect(holdsBy(undefined, 0)('mine', false, 50)).toBe(false);
  });
});

describe('the prices of the market', () => {
  const group = (slab: Slab, count: number, lowestCents: number | null) =>
    ({ slab, asks: { count, lowestCents }, bids: { count: 3 } }) as Group;
  const market = { grades: [group(TEN, 9, 8_500), group(NINE, 1, 4_100), group(null, 2, 1_200)] };
  const listings = [
    listing('a', 'north', { price: amount(7_000), isOnHold: true }),
    listing('b', 'hill', { price: amount(7_500) }),
    listing('c', 'lot', { price: { state: 'ask', cents: null } }),
    listing('soon', 'lot', { visibility: 'teaser', price: { state: 'coming_soon', cents: null } }),
    listing('raw', 'lot', { slab: null, price: amount(1_000), isOnHold: true }),
  ];
  const asksOfAll = (isWhole: (slab: Slab) => boolean) =>
    withAsks(market, listings, isWhole).grades.map(({ asks }) => [asks.count, asks.lowestCents]);

  it('are those of the copies on the page, so that no two numbers contradict each other', () => {
    expect(asksOfAll(() => true)).toEqual([
      [4, 7_500],
      [0, null],
      [1, null],
    ]);
    expect(withAsks(market, listings, () => true).grades[0]?.bids.count).toBe(3);
  });

  it('stay as they are for a grade of which the page does not have all', () => {
    expect(asksOfAll((slab) => slab === TEN)).toEqual([
      [4, 7_500],
      [1, 4_100],
      [2, 1_200],
    ]);
  });
});

describe('what waits besides', () => {
  const own = [
    { id: 'mine', slab: TEN },
    { id: 'nine', slab: { ...NINE, certNumber: '1' } },
    { id: 'raw', slab: null },
    { id: 'no grade', slab: { grader: 'PSA' as const, grade: null } },
  ];
  const offers = [
    offer('here'),
    offer('low', { itemId: 'nine', amountCents: 3_000 }),
    offer('best', { itemId: 'nine', amountCents: 4_000 }),
    offer('of raw', { itemId: 'raw', amountCents: 900 }),
    offer('asked', { itemId: 'mine', isYourTurn: false, amountCents: 8_200 }),
    offer('asked there', { itemId: 'nine', isYourTurn: false, amountCents: 4_200 }),
    offer('over', { itemId: 'nine', amountCents: 4_300, expiresAt: inMinutes(-1) }),
    offer('no page', { itemId: 'no grade' }),
    offer('of others', { itemId: 'another card' }),
  ];

  it('is told of each other grade, with the best offer first', () => {
    expect(
      waitingElsewhere(offers, own, TEN, OFF).map(({ slab, best, count }) => [
        slab,
        best.id,
        count,
      ]),
    ).toEqual([
      [NINE, 'best', 2],
      [null, 'of raw', 1],
    ]);
    expect(waitingElsewhere(offers, own, NINE, OFF).map(({ best }) => best.id)).toEqual([
      'here',
      'of raw',
    ]);
    expect(waitingElsewhere([], own, TEN, OFF)).toEqual([]);
  });

  it('is also what the buyer has to answer, and only for the grade of the page', () => {
    expect(askedOf(offers, [mine('mine')], OFF).map(({ id }) => id)).toEqual(['asked']);
    expect(waitingOf(offers, [mine('mine')], OFF).map(({ id }) => id)).toEqual(['here']);
  });
});

describe('the own copy for a bid', () => {
  const sent = (id: string, values: Partial<Mine> = {}) => mine(id, { isSent: true, ...values });
  const asked = (...copies: Mine[]) => toAskAbout(copies)?.id;

  it('is the dearest that is sent, and another one only when none is', () => {
    expect(asked(sent('a'), sent('b', { priceCents: 9_000 }), mine('c'))).toBe('b');
    expect(asked(sent('a'), sent('ask', { priceCents: null }))).toBe('ask');
    expect(asked(sent('a'), sent('held', { isOnHold: true }))).toBe('a');
    expect(asked(mine('a'), mine('b', { priceCents: 9_000 }))).toBe('b');
    expect(asked(mine('hidden', { isForSale: false }))).toBe('hidden');
    expect(asked()).toBeUndefined();
  });

  it('can be another one, but none that the API would refuse', () => {
    const copies = [
      sent('mine'), // the API was asked about this one
      sent('same', { priceCents: 7_800 }),
      sent('ask', { priceCents: null }),
      sent('cheap', { priceCents: 7_799 }),
      sent('held', { isOnHold: true }),
      sent('soon', { isForSale: false }),
      mine('booth only'),
    ];
    expect(othersFor(bid(7_800), copies).map(({ id }) => id)).toEqual(['same', 'ask']);
  });
});

describe('a lower price', () => {
  it('ends the offers that are higher, and the best one is the one to know of', () => {
    const offers = [
      offer('a', { amountCents: 7_000 }),
      offer('b', { amountCents: 8_000, isYourTurn: false }),
      offer('over', { amountCents: 9_000, status: 'declined' }),
      offer('shown', { amountCents: 9_000, inCollection: true }),
      offer('other', { amountCents: 9_000, itemId: 'other' }),
    ];
    const lost = (cents: number | null | undefined) => endedBy(offers, 'mine', cents)?.id;
    expect(lost(6_999)).toBe('b');
    expect(lost(7_999)).toBe('b');
    expect(lost(8_000)).toBeUndefined();
    expect(lost(null)).toBeUndefined();
    expect(lost(undefined)).toBeUndefined();
  });
});

describe('the own copies', () => {
  const about = { slab: TEN, handle: 'me', isWhole: true };
  const ids = (found: readonly Mine[]) => found.map(({ id }) => id);

  it('are of this card, also under an id of their own while nobody else sees them', () => {
    const words = {
      id: 'card',
      sport: 'football',
      brand: 'Donruss',
      year: '2023',
      setName: 'Optic',
      insertName: '',
      cardNumber: 'RS-12',
      variation: '',
      parallel: 'Pink',
      player: 'Bryce Young',
    } as NonNullable<Stocked['card']>;
    const box = { id: 'box', upc: '1' } as NonNullable<Stocked['sealedProduct']>;
    const of = (id: string, card: Partial<typeof words>) =>
      item(id, { card: { ...words, id, ...card } });
    const items = [
      of('typed', { cardNumber: 'rs12', player: 'BRYCE YOUNG' }),
      of('card', { parallel: 'another name by now' }),
      of('other number', { cardNumber: '13' }),
      of('other parallel', { parallel: 'Blue' }),
      of('other player', { player: 'Tank Dell' }),
      item('no name', { card: null }),
      item('box', { card: null, sealedProduct: { ...box, id: 'own' } }),
      item('other box', { card: null, sealedProduct: { ...box, id: 'x', upc: null } }),
    ];
    const found = stockOf(items, { card: words, sealedProduct: null });
    expect(found.map(({ id }) => id)).toEqual(['typed', 'card']);
    expect(stockOf(items, { card: null, sealedProduct: box }).map(({ id }) => id)).toEqual(['box']);
    expect(stockOf(items, { card: null, sealedProduct: { ...box, upc: null } })).toEqual([]);
  });

  it('are those of this grade, from the page and from the inventory', () => {
    const found = mineOf(
      {
        ...about,
        listings: [
          listing('dear', 'me', { price: amount(9_900) }),
          listing('cheap', 'me', { price: amount(8_800) }),
          listing('nine', 'me', { slab: NINE }),
          listing('theirs', 'north'),
        ],
        stock: [
          item('cheap', { visibility: 'live', priceCents: 7_000 }),
          item('hidden', { priceCents: null }),
          item('taken down', { removal: {} as Stocked['removal'] }),
          item('sold meanwhile', { visibility: 'live' }),
        ],
      },
      OFF,
    );
    expect(ids(found)).toEqual(['cheap', 'dear', 'hidden']);
    // The page is newer than the inventory on the phone.
    expect(found[0]).toMatchObject({ priceCents: 8_800, name: 'No. cert cheap · you ask $88' });
    expect(found[2]).toMatchObject({ isForSale: false, name: 'No. cert hidden · no price' });
  });

  it('also has one that is for sale and behind the end of a long list', () => {
    const stock = [item('far', { visibility: 'live' })];
    expect(ids(mineOf({ ...about, listings: [], stock, isWhole: false }, OFF))).toEqual(['far']);
    expect(ids(mineOf({ ...about, listings: [], stock }, OFF))).toEqual([]);
  });

  it('say where buyers find them', () => {
    const mineAt = (values: Partial<Listing>, payments = false) =>
      mineOf(
        { ...about, listings: [listing('a', 'me', values)], stock: [] },
        { now: NOW, payments },
      )[0];
    const placeOf = (...values: Parameters<typeof mineAt>) => mineAt(...values)?.place;
    expect(mineAt({ booths: [] })?.isLost).toBe(true);
    expect(mineAt({ booths: [booth('214')] })?.isLost).toBe(false);
    expect(mineAt({ booths: [], ships: true }, true)?.isLost).toBe(false);
    expect(placeOf({ booths: [booth('214')] })).toBe('at Booth 214');
    expect(placeOf({ booths: [booth('214', 4 * 1_440)] })).toBe('at Booth 214 from Sat, Jan 2');
    expect(placeOf({ booths: [booth(null)] })).toBeUndefined();
    expect(placeOf({ booths: [] })).toBeUndefined();
    expect(placeOf({ booths: [], ships: true })).toBeUndefined();
    expect(placeOf({ booths: [], ships: true }, true)).toBe('online');
  });

  it('are only sent while people can pay online', () => {
    const isSent = (payments: boolean, values: Partial<Listing>, stock: Stocked[] = []) =>
      mineOf(
        { ...about, listings: [listing('a', 'me', values)], stock, isWhole: false },
        { now: NOW, payments },
      ).map((one) => one.isSent);
    expect(isSent(true, { ships: true })).toEqual([true]);
    expect(isSent(false, { ships: true })).toEqual([false]);
    expect(isSent(true, {})).toEqual([false]);
    // Behind the end of the list only the inventory knows it.
    const live = item('far', { visibility: 'live', ships: true });
    const next = item('next', { visibility: 'next_show', ships: true });
    expect(isSent(true, {}, [live, next])).toEqual([false, true, false]);
  });

  it('do not have the price of one that is coming soon in public', () => {
    const [soon] = mineOf(
      {
        ...about,
        listings: [
          listing('a', 'me', {
            visibility: 'teaser',
            price: { state: 'coming_soon', cents: null },
          }),
        ],
        stock: [item('a', { visibility: 'teaser' })],
      },
      OFF,
    );
    expect(soon).toMatchObject({ isForSale: false, isComingSoon: true, priceCents: 8_800 });
  });
});

describe('"Buy from"', () => {
  const rows = (listings: Listing[], about = OFF) =>
    asksOf(listings, TEN, { ...about, own: ['me', 'second'], shop: 'me' });

  it('has one row for each seller and price, the cheapest first and "Ask me" last', () => {
    const found = rows([
      listing('ask', 'lot', { price: { state: 'ask', cents: null } }),
      listing('a', 'north'),
      listing('b', 'me', { price: amount(8_800), booths: [booth('214')] }),
      listing('c', 'me', { price: amount(8_800), booths: [booth('214')] }),
      listing('d', 'north', { price: amount(9_000), booths: [] }),
      listing('e', 'second', { price: amount(8_900), booths: [] }),
      listing('soon', 'north', { visibility: 'teaser' }),
      listing('nine', 'north', { slab: NINE, price: amount(100) }),
    ]);
    expect(found.map(({ who, more, price, isMine }) => [who, more, price.cents, isMine])).toEqual([
      ['NORTH', 'Booth 22', 8_500, false],
      ['You', 'Booth 214, 2 cards', 8_800, true],
      ['SECOND', '', 8_900, true],
      ['NORTH', '', 9_000, false],
      ['LOT', 'Booth 22', null, false],
    ]);
  });

  it('says that one is on hold, and never adds it to one that is free', () => {
    const found = rows([listing('a', 'north'), listing('b', 'north', { isOnHold: true })]);
    expect(found.map(({ more }) => more)).toEqual(['Booth 22', 'Booth 22, On hold']);
    expect(found.map(({ isOnHold }) => isOnHold)).toEqual([false, true]);
  });

  it('says the lowest price of the others that somebody can pay now', () => {
    const of = (...listings: Listing[]) => lowestOfOthers(rows(listings));
    const held = listing('a', 'north', { price: amount(7_000), isOnHold: true });
    const own = listing('b', 'second', { price: amount(7_500) });
    const ask = listing('c', 'lot', { price: { state: 'ask', cents: null } });
    expect(of(held, own, ask, listing('d', 'hill'))).toBe(8_500);
    expect(of(held, own, ask)).toBeUndefined();
    expect(of(listing('free', 'hill', { price: amount(0) }))).toBe(0);
  });

  it('tells two shops of the same name apart', () => {
    const seller = (handle: string) => ({ seller: { handle, displayName: 'Card Shop' } });
    const found = rows([
      listing('a', 'one', seller('one')),
      listing('b', 'one', { ...seller('one'), price: amount(9_000) }),
      listing('c', 'two', { ...seller('two'), price: amount(9_500), booths: [] }),
    ]);
    expect(found.map(({ who, more }) => `${who}: ${more}`)).toEqual([
      'Card Shop: @one, Booth 22',
      'Card Shop: @one, Booth 22',
      'Card Shop: @two',
    ]);
  });

  it('is only sold online while people can pay online', () => {
    const sent = [listing('a', 'north', { ships: true, booths: [] })];
    expect(rows(sent)[0]).toMatchObject({ more: '', isOnline: false });
    expect(rows(sent, ON)[0]).toMatchObject({ more: 'Ships', isOnline: true });
  });

  it('shows the own one wherever it stands', () => {
    const all = rows([
      ...['a', 'b', 'c'].map((handle, index) =>
        listing(handle, handle, { price: amount(1_000 + index) }),
      ),
      listing('mine', 'me', { price: amount(50_000) }),
    ]);
    expect(shortList(all, 2).map(({ who }) => who)).toEqual(['A', 'B', 'You']);
  });
});

describe('the large numbers', () => {
  const some = (values: Partial<Parameters<typeof figuresOf>[0]>) =>
    figuresOf({
      highBidCents: undefined,
      lowAskCents: 8_500,
      lastSale: undefined,
      mine: [mine('mine')],
      toBuy: '5',
      isOnlyMine: false,
      ...values,
    }).map(({ label, value }) => `${label} ${value}`);

  it('are bid, ask and sale, and otherwise what else there is to say', () => {
    const lastSale = { label: 'Last sale, Dec 21', value: '$82' };
    expect(some({ highBidCents: 7_800, lastSale })).toEqual([
      'High bid $78',
      'Low ask $85',
      'Last sale, Dec 21 $82',
    ]);
    expect(some({})).toEqual(['Low ask $85', 'Your price $88', 'For sale 5']);
    expect(some({ mine: [] })).toEqual(['Low ask $85', 'For sale 5']);
    expect(some({ mine: [], toBuy: '1' })).toEqual(['Low ask $85']);
    expect(some({ mine: [], toBuy: '0', lowAskCents: null })).toEqual([]);
  });

  it('are only the own price while nobody else has one', () => {
    expect(some({ isOnlyMine: true, lowAskCents: 8_800, toBuy: '1' })).toEqual(['Your price $88']);
    const asks = [mine('mine', { priceCents: null })];
    expect(some({ isOnlyMine: true, lowAskCents: null, mine: asks, toBuy: '1' })).toEqual([
      'Your price Ask me',
    ]);
    // Only the shop sees it, so nobody can buy it at that price.
    const hidden = [mine('mine', { isForSale: false })];
    expect(some({ mine: hidden, lowAskCents: null, toBuy: '0' })).toEqual([]);
  });

  it('are smaller when three of them are long', () => {
    const of = (...values: string[]) => values.map((value) => ({ label: '', value }));
    expect(isLong(of('$9,800', '$36,500', '$36,250'))).toBe(true);
    expect(isLong(of('$36,500', '$36,000'))).toBe(false);
    expect(isLong(of('$78', '$85', '$82'))).toBe(false);
  });
});

describe('the grade that the page begins with', () => {
  const group = (slab: Slab, asks: number, sales: number): Group =>
    ({ slab, asks: { count: asks }, sales: { count: sales } }) as Group;
  const grades = [group(TEN, 1, 4), group(NINE, 6, 9), group(null, 8, 0)];

  it('is an own one, then the one that sells most, and before payments the one with the most copies', () => {
    expect(firstGrade({ grades }, [item('a')], true)).toBe(TEN);
    expect(firstGrade({ grades }, [], true)).toBe(NINE);
    expect(firstGrade({ grades }, [], false)).toBe(null);
    expect(firstGrade({ grades: [] }, [], true)).toBe(null);
  });

  it('is the own one for which the best offer waits', () => {
    const own = [
      { id: 'mine', slab: TEN },
      { id: 'nine', slab: NINE },
    ];
    expect(firstGrade({ grades }, own, false)).toBe(TEN);
    expect(firstGrade({ grades }, own, false, offer('a', { itemId: 'nine' }))).toBe(NINE);
    // Nobody else sees that one, so the market has no such grade.
    const hidden = [...own, { id: 'eight', slab: { ...NINE, grade: '8' } }];
    expect(firstGrade({ grades }, hidden, false, offer('a', { itemId: 'eight' }))).toBe(TEN);
  });
});

describe('the numbers beside the chart', () => {
  it('says it in whole percent', () => {
    expect(moveText(840)).toBe('+8% in 30 days');
    expect(moveText(-1_250)).toBe('\u221213% in 30 days');
    expect(moveText(-20)).toBe('The same in 30 days');
  });

  it('are about the prices of the others before there is a sale', () => {
    const listings = [
      listing('a', 'north'),
      listing('b', 'me', { price: amount(12_000) }),
      listing('held', 'lot', { price: amount(99_000), isOnHold: true }),
      listing('nine', 'lot', { slab: NINE, price: amount(4_000) }),
      listing('soon', 'lot', { visibility: 'teaser' }),
    ];
    const about = { figures: [{ label: 'Low ask', value: '$85' }], gradeCount: 2, isMore: false };
    expect(factsOfAsks(listings, TEN, about)).toEqual([
      ['Highest ask', '$120'],
      ['For sale in all grades', '3'],
    ]);
    // It is the own price, which the page says already.
    const figures = [{ label: 'Your price', value: '$120' }];
    expect(factsOfAsks(listings, TEN, { ...about, figures, gradeCount: 1 })).toEqual([]);
    expect(factsOfAsks(listings, TEN, { ...about, isMore: true })).toEqual([
      ['For sale in all grades', '3+'],
    ]);
    expect(factsOfAsks([], TEN, { ...about, gradeCount: 0 })).toEqual([]);
    // Two own ones at two prices, and nobody else: nothing here is what others ask.
    expect(factsOfAsks(listings, TEN, { ...about, isOnlyMine: true })).toEqual([
      ['For sale in all grades', '3'],
    ]);
  });

  it('counts the 30 days as the API does', () => {
    const points = ['2026-12-29', '2026-11-30', '2026-11-29'].map((soldOn) => ({ soldOn }));
    expect(countSince(points, '2026-12-29')).toBe(2);
  });
});
