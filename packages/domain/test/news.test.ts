import { describe, expect, it } from 'vitest';

import {
  addressNews,
  DEAL_SIDES,
  dealNews,
  HOLD_NEWS,
  type News,
  NEWS,
  NEWS_KINDS,
  newsSide,
  newsTarget,
  RELEASE_REASONS,
  SALE_CHANGES,
  SALE_NEWS,
} from '../src/index.ts';

const members = new Map([
  [
    'shop',
    [
      { userId: 'owner', role: 'owner' as const },
      { userId: 'staff', role: 'staff' as const },
    ],
  ],
]);
const about = { kind: 'sale_paid', groupId: 'sale', refId: 'sale', by: null } as const;
const toShop = { ...about, to: 'seller', sellerId: 'shop' } as const;
const readers = (...news: News[]) => addressNews(news, members).map(({ userId }) => userId);

describe('who is told', () => {
  it('is everyone who works for the seller, or only the owner', () => {
    expect(readers(toShop)).toEqual(['owner', 'staff']);
    expect(readers({ ...toShop, to: 'owner' })).toEqual(['owner']);
    expect(readers({ ...toShop, sellerId: 'a seller without members' })).toEqual([]);
  });

  it('is never the side that has done it, and nobody else is left out', () => {
    expect(readers({ ...toShop, by: 'staff' })).toEqual([]);
    expect(readers({ ...toShop, by: 'the buyer' })).toEqual(['owner', 'staff']);
    const toBuyer = { ...about, to: 'person', userId: 'the buyer' } as const;
    expect(readers({ ...toBuyer, by: 'the buyer' })).toEqual([]);
    expect(readers({ ...toBuyer, by: 'staff' })).toEqual(['the buyer']);
  });

  it('takes a buyer who joined the staff later for the buyer, whoever has done it', () => {
    const deal = { ...toShop, butNot: 'staff' };
    expect(readers({ ...deal, by: 'staff' })).toEqual(['owner']); // the buyer did it, and not the shop
    expect(readers({ ...deal, by: null })).toEqual(['owner']);
    expect(readers({ ...deal, by: 'owner' })).toEqual([]);
  });

  it('tells the colleagues of a bidder too, or their silence would say who it was', () => {
    const bid = { ...toShop, kind: 'bid_received', butNot: 'staff', evenOwn: true } as const;
    expect(readers({ ...bid, by: 'staff' })).toEqual(['owner']);
  });

  it('is one row for each person, kind and thing, in one order', () => {
    const one = { kind: 'message_received', by: null, to: 'person', userId: 'b' } as const;
    const rows = addressNews(
      [
        { ...one, groupId: 'y', refId: '1' },
        { ...one, groupId: 'x', refId: '2', count: 3 },
        { ...one, userId: 'a', groupId: 'x', refId: '3' },
        { ...one, groupId: 'x', refId: '4', count: 2 },
      ],
      members,
    );
    expect(rows.map((row) => [row.userId, row.groupId, row.refId, row.count])).toEqual([
      ['a', 'x', '3', 1],
      ['b', 'x', '4', 5],
      ['b', 'y', '1', 1],
    ]);
    expect(rows[0]).toMatchObject({ kind: 'message_received', sellerId: null });
  });
});

describe('news for the sides of a deal', () => {
  const deal = { sellerId: 'shop', buyerId: 'the buyer' };

  it('is for the buyer, for the seller, or for both without the one who has done it', () => {
    const readersOf = (by: string | null, sides = DEAL_SIDES as readonly ('buyer' | 'seller')[]) =>
      readers(...dealNews({ ...about, by }, sides, deal)).toSorted();
    expect(readersOf(null)).toEqual(['owner', 'staff', 'the buyer']);
    expect(readersOf('staff')).toEqual(['the buyer']);
    expect(readersOf('the buyer')).toEqual(['owner', 'staff']);
    expect(readersOf(null, ['buyer'])).toEqual(['the buyer']);
    expect(readersOf('the buyer', ['buyer'])).toEqual([]);
  });

  it('is only for the seller when nobody knows who has bought it', () => {
    expect(readers(...dealNews(about, DEAL_SIDES, { ...deal, buyerId: null }))).toEqual([
      'owner',
      'staff',
    ]);
  });

  it('says for whom someone is told', () => {
    expect([newsSide('sale_paid', 'shop'), newsSide('sale_paid', null)]).toEqual([
      'seller',
      'buyer',
    ]);
    const aboutNoDeal = NEWS_KINDS.filter((kind) => newsSide(kind, null) === null);
    expect(aboutNoDeal.toSorted()).toEqual([
      'bid_received',
      'booth_changed',
      'item_cheaper',
      'notice',
      'seller_listed',
      'show_changed',
      'staff_invited',
      'want_offered',
    ]);
  });

  it('of a hold is for whoever has not ended it, and never for whoever has bought the item', () => {
    const told = RELEASE_REASONS.map((reason) => [reason, HOLD_NEWS[reason].join()]);
    expect(Object.fromEntries(told)).toEqual({
      expired: 'buyer,seller',
      cancelled_by_buyer: 'seller',
      cancelled_by_seller: 'buyer',
      sold_to_other: 'buyer',
      sold: '',
      payment_failed: '', // of an online sale, which tells it
    });
  });
});

describe('the steps of a sale', () => {
  it('tell the ones who have to know, and nobody what is only between us and the provider', () => {
    const silent = SALE_CHANGES.filter((change) => SALE_NEWS[change] === null);
    expect(silent.toSorted()).toEqual([
      'nothing_taken',
      'refund_failed',
      'transferred', // it would tell the buyer that the seller can be paid
      'was_taken',
    ]);
    const onlyBuyer = SALE_CHANGES.filter((change) => SALE_NEWS[change]?.to === 'buyer');
    expect(onlyBuyer.toSorted()).toEqual(['not_paid', 'refund_done', 'shipped']);
  });
});

describe('the texts', () => {
  /** Someone else can read a phone that lies on the table. Look at each new text with that in mind. */
  it('say nothing about a card, an amount, a person or a reason', () => {
    const texts = NEWS_KINDS.flatMap((kind) =>
      [1, 3].flatMap((count) =>
        (['buyer', 'seller'] as const).map((side) => NEWS[kind].text(count, side)),
      ),
    );
    expect([...new Set(texts)]).toEqual([
      'You have a new offer',
      '3 new offers',
      'There is an answer to an offer',
      'An offer was accepted',
      'An offer was declined',
      'An offer is over',
      'A hold is over',
      'There are bids for cards that you have',
      'Your bid was accepted',
      'A bid is over',
      'A purchase is paid',
      'A sale is paid. Send it now',
      'A purchase needs you',
      'A sale was cancelled',
      'A card is on its way to you',
      'A card has arrived',
      'A sale is complete',
      'There is news about a refund',
      'There is news about a problem with a sale',
      'You have a new message',
      '3 new messages',
      'A card on your want list is for sale',
      '3 cards on your want list are for sale',
      'A card that you follow has a lower price',
      'A seller that you follow has new cards',
      'A show that you follow has changed',
      'There is news about your table',
      'You are invited to a team',
      'There is a message from us',
    ]);
  });

  it('open the listing itself when only one card of the want list is there', () => {
    expect([newsTarget('want_offered', 1), newsTarget('want_offered', 2)]).toEqual([
      'listing',
      'want_matches',
    ]);
    expect(newsTarget('offer_received', 1)).toBe('offer');
  });
});
