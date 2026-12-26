import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  addresses,
  auditLog,
  bids,
  blocks,
  items,
  offers,
  sales,
  sealedProducts,
  sellerMembers,
  users,
} from '@app/db';
import type { FakeCard } from '@app/providers/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import {
  type Bidder,
  type BidBody,
  bidTools,
  type Shop,
  SLAB,
  waitForRoomInTheHour,
} from './bids-scene.ts';
import { createSteps, giveCard, type Steps } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, errorOf, minutesFromNow } from './test-deals.ts';

let api: TestApi;
let steps: Steps;
let tools: ReturnType<typeof bidTools>;
let shop: Shop;
let anna: Bidder;
let cardId: string;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api);
  tools = bidTools(api);
});
afterAll(async () => {
  await steps.close();
  await api.close();
});
beforeEach(async () => {
  await waitForRoomInTheHour();
  [shop, anna, cardId] = [await tools.addShop(), await tools.addBidder(), await api.addCard()];
}, 30_000);
afterEach(() => {
  api.payments.isDown = false;
  api.payments.areRefundsPending = false;
  tools.throwReported();
});

const change = (itemId: string, values: Partial<typeof items.$inferInsert>) =>
  api.db.update(items).set(values).where(eq(items.id, itemId));
const rowOf = async (bidId: string) =>
  (await api.db.select().from(bids).where(eq(bids.id, bidId)))[0];
const listOwn = async ({ person }: Bidder, query: string) => {
  const response = await api.call(person, 'GET', `/v1/bids?${query}`);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<{ bids: BidBody[]; next: string | null }>();
};
const isIn = async (bidId: string, tab: 'open' | 'closed') =>
  (await listOwn(anna, `tab=${tab}`)).bids.some(({ id }) => id === bidId);
/** Hours from now, as a whole number. */
const hoursTo = (time: string | Date | undefined) =>
  Math.round((new Date(time ?? 0).getTime() - Date.now()) / 3_600_000);

const BOX = {
  sport: 'baseball' as const,
  brand: 'Topps',
  year: '2024',
  name: 'Series 1',
  boxType: 'hobby_box' as const,
  source: 'test list',
  searchWords: ['topps'],
};

describe('a new bid', () => {
  it('says all that the bidder has to know, and leaves a trace without the payment method', async () => {
    const card = { brand: 'Topps', year: '2011', setName: 'Update', cardNumber: 'US175' };
    cardId = await api.addCard({ ...card, player: 'Mike Trout' });
    const slab = { grader: 'PSA', grade: 'GEM MT 10' };
    const response = await tools.place(anna, cardId, { slab, amountCents: 4_000 });
    expect([response.statusCode, response.headers['cache-control']]).toEqual([201, 'no-store']);
    const bid = response.json<BidBody>();
    const fullHour = new Date();
    fullHour.setUTCHours(fullHour.getUTCHours() + 1, 0, 0, 0);
    expect(bid).toEqual({
      id: expect.any(String) as string,
      cardId,
      sealedProductId: null,
      slab: SLAB,
      title: '2011 Topps Update #US175 Mike Trout (base) PSA 10',
      amountCents: 4_000,
      currency: 'USD',
      isAnonymous: true,
      status: 'open',
      endedBecause: null,
      expiresAt: expect.any(String) as string,
      shownFrom: fullHour.toISOString(),
      offerId: null,
      createdAt: expect.any(String) as string,
    });
    expect(hoursTo(bid.expiresAt)).toBe(48);
    expect(await api.db.select().from(auditLog).where(eq(auditLog.entityId, bid.id))).toMatchObject(
      [
        {
          actorId: anna.person.id,
          action: 'bid.created',
          entity: 'bid',
          after: { cardId, sealedProductId: null, ...SLAB, amountCents: 4_000, isAnonymous: true },
        },
      ],
    );
    await tools.passHour();
    expect((await listOwn(anna, 'tab=open')).bids).toMatchObject([{ id: bid.id, shownFrom: null }]);
  });

  it('is for a sealed box with a barcode too', async () => {
    const added = await api.db
      .insert(sealedProducts)
      .values([{ ...BOX, upc: '00887521117253' }, BOX, { ...BOX, sellerId: shop.sellerId }])
      .returning();
    const [scanned = '', without = '', typed = ''] = added.map(({ id }) => id);
    const { person, card: paymentMethodId } = anna;
    const bid = (body: object) =>
      tools.post(person, '/bids', {
        amountCents: 9_000,
        isAnonymous: true,
        paymentMethodId,
        ...body,
      });
    expect(codeOf(await bid({ sealedProductId: without }))).toBe('409 no_barcode');
    expect(codeOf(await bid({ sealedProductId: typed }))).toBe('404 not_found');
    const placed = await bid({ sealedProductId: scanned });
    expect(placed.json()).toMatchObject({ cardId: null, sealedProductId: scanned, slab: null });
    const itemId = await api.addItem(shop.sellerId, {
      cardId: null,
      sealedProductId: scanned,
      visibility: 'live',
      ships: true,
    });
    await tools.passHour();
    const { bids: listed } = await tools.listFor(shop.owner);
    expect(listed).toMatchObject([{ slab: null, items: [{ id: itemId, refusal: null }] }]);
    expect(codeOf(await tools.accept(shop.owner, listed[0]?.id ?? '', itemId))).toBe('200');
  });

  it('is only for boxes that everyone can find', async () => {
    const [box] = await api.db
      .insert(sealedProducts)
      .values({ ...BOX, upc: '00887521117260', source: 'seller' })
      .returning();
    const sealedProductId = box?.id ?? '';
    const bid = async () => {
      const forBox = { cardId: undefined, slab: undefined, sealedProductId };
      return codeOf(await tools.place(await tools.addBidder(), cardId, forBox));
    };
    expect(await bid()).toBe('404 not_found'); // a seller has typed it in, and nobody has one now
    const itemId = await api.addItem(shop.sellerId, { cardId: null, sealedProductId });
    expect(await bid()).toBe('404 not_found');
    await change(itemId, { visibility: 'next_show' });
    expect(await bid()).toBe('201');
    const isOwner = eq(users.id, shop.owner.id);
    await api.db.update(users).set({ status: 'suspended' }).where(isOwner);
    expect(await bid()).toBe('404 not_found');
  });

  it.each([
    ['/slab', 'required', { slab: undefined }],
    ['/slab/grade', 'not_a_grade', { slab: { grader: 'PSA', grade: '11' } }],
    ['/slab/grade', 'not_a_grade', { slab: { grader: 'PSA', grade: '9\0' } }],
    ['/cardId', 'required', { cardId: undefined, slab: undefined }],
    ['/sealedProductId', 'more_than_one_product', { sealedProductId: randomUUID() }],
    ['/slab', 'not_for_a_box', { cardId: undefined, sealedProductId: randomUUID() }],
    ['/paymentMethodId', 'unknown', { paymentMethodId: 'pm_of_someone' }],
  ])('is refused for %s: %s', async (path, issue, mistake) => {
    const response = await tools.place(anna, cardId, mistake);
    expect(codeOf(response)).toBe('400 invalid_request');
    expect(errorOf(response).details).toEqual([{ path, issue }]);
  });

  it('needs an answer to whether the name is shown', async () => {
    const response = await tools.place(anna, cardId, { isAnonymous: undefined });
    expect(errorOf(response).details).toMatchObject([{ path: '/isAnonymous' }]);
  });

  it('is only for cards that everyone can find', async () => {
    const hidden = await api.addCard({ source: 'seller', sellerId: shop.sellerId });
    const typed = await api.addCard({ source: 'seller' }); // nobody has published one
    for (const id of [hidden, typed, randomUUID()]) {
      expect(codeOf(await tools.place(anna, id))).toBe('404 not_found');
    }
  });

  it('waits for an address, and for the payment of what they have bought', async () => {
    const ben = await tools.addBidder();
    const { id: buyerId } = ben.person;
    await api.db.delete(addresses).where(eq(addresses.userId, buyerId));
    expect(codeOf(await tools.place(ben, cardId))).toBe('409 address_required');
    await api.addAddress(buyerId);
    const bought = await tools.addCopy(shop.sellerId, await api.addCard());
    const unpaid = { buyerId, state: 'reserved', paymentState: 'failed' } as const;
    const { saleId } = await api.addOnlineSale(bought, unpaid);
    expect(codeOf(await tools.place(ben, cardId))).toBe('409 pay_first');
    await api.db
      .update(sales)
      .set({ paymentState: 'processing', paymentProblem: null })
      .where(eq(sales.id, saleId));
    expect(codeOf(await tools.place(ben, cardId))).toBe('201');
  });

  it('is not possible for some weeks after several purchases that were not paid', async () => {
    const buyerId = anna.person.id;
    const addSale = async (values: Parameters<TestApi['addOnlineSale']>[1]) => {
      const itemId = await tools.addCopy(shop.sellerId, await api.addCard());
      await api.addOnlineSale(itemId, { buyerId, state: 'cancelled', ...values });
    };
    const { unpaidDays, unpaidLimit } = businessConfig.bids;
    await addSale({ endedBecause: 'payment_failed' });
    const longAgo = minutesFromNow(-unpaidDays * 24 * 60 - 1);
    await addSale({ endedBecause: 'payment_failed', createdAt: longAgo });
    // None of these is the fault of the buyer.
    await addSale({ endedBecause: 'cancelled_by_seller' });
    await addSale({ endedBecause: 'sold_at_booth' });
    await addSale({ state: 'refunded', endedBecause: 'not_shipped' });
    expect(codeOf(await tools.place(anna, await api.addCard()))).toBe('201');
    for (let count = 1; count < unpaidLimit; count += 1) {
      await addSale({ endedBecause: 'cancelled_by_buyer' });
    }
    expect(codeOf(await tools.place(anna, cardId))).toBe('409 bids_paused');
  });

  /** The bidder pays with another card after the first one has failed. We hear of it with the next step. */
  const payLater = async (saleId: string) => {
    const pay = await tools.post(anna.person, `/sales/${saleId}/pay`);
    const { clientSecret } = pay.json<{ clientSecret: string }>();
    await api.payments.finishAsBuyer(clientSecret.split('_secret')[0] ?? '');
  };
  type Bought = { saleId: string; itemId: string; offerId: string };
  const cancelAs = (who: () => Person) => async (bought: Bought) =>
    codeOf(await tools.post(who(), `/sales/${bought.saleId}/cancel`));
  const sellAtTable = async ({ itemId }: Bought, more: Record<string, unknown> = {}) => {
    const body = { clientId: randomUUID(), priceCents: 9_000, showId: null, ...more };
    return codeOf(await tools.post(shop.owner, `/items/${itemId}/mark-sold`, body));
  };
  const cancel = cancelAs(() => shop.owner);
  const giveUp = cancelAs(() => anna.person);
  const afterPaying = (end: (bought: Bought) => Promise<string>) => async (bought: Bought) => {
    await payLater(bought.saleId);
    return end(bought);
  };
  it.each<[FakeCard, string, (bought: Bought) => Promise<string>, boolean]>([
    ['declined', 'the bidder cancels', giveUp, true],
    ['declined', 'the seller does not wait', cancel, true],
    ['declined', 'the seller sells it at the table', sellAtTable, true],
    [
      'declined',
      'the bidder comes to the table and pays there',
      (bought) => sellAtTable(bought, { offerId: bought.offerId }),
      false,
    ],
    [
      'declined',
      'the bidder pays with another card, and then the seller cancels',
      afterPaying(async (bought) => {
        await steps.step(bought.saleId);
        return cancel(bought);
      }),
      false,
    ],
    // The money is taken and goes back.
    [
      'declined',
      'the seller cancels before we hear that the bidder has paid',
      afterPaying(cancel),
      false,
    ],
    [
      'declined',
      'the seller sells it at the table before we hear that the bidder has paid, and the refund waits',
      afterPaying((bought) => {
        api.payments.areRefundsPending = true;
        return sellAtTable(bought);
      }),
      false,
    ],
    ['declined', 'the bidder pays, and cancels before we hear of it', afterPaying(giveUp), true],
    // The seller could end it at once, and stop an honest bidder.
    ['needsBuyer', 'the seller does not wait for the bank', cancel, false],
    [
      'needsBuyer',
      'the seller sells it at the table before the bank has asked',
      sellAtTable,
      false,
    ],
    ['needsBuyer', 'the bidder does not want to be asked', giveUp, true],
    ['works', 'the seller cancels', cancel, false],
  ])(
    'is not possible after two purchases that were not paid: %s, %s',
    async (card, _name, end, stops) => {
      anna.card = await giveCard(api, anna.person, card);
      expect(businessConfig.bids.unpaidLimit).toBe(2);
      for (const answer of ['201', stops ? '409 bids_paused' : '201']) {
        const bid = await tools.addBid(anna, cardId);
        const itemId = await tools.addCopy(shop.sellerId, cardId);
        const { id: offerId, sale } = (
          await tools.accept(shop.owner, bid.id, itemId)
        ).json<OfferView>();
        const saleId = sale?.id ?? '';
        await steps.step(saleId);
        const [row] = await api.db.select().from(sales).where(eq(sales.id, saleId));
        const problems = {
          declined: 'declined',
          needsBuyer: 'confirm',
          works: null,
          pending: null,
        };
        expect(row?.paymentProblem).toBe(problems[card]);
        expect(['200', '201']).toContain(await end({ saleId, itemId, offerId }));
        await steps.step(saleId);
        const next = await tools.place(anna, await api.addCard(), { amountCents: 100 });
        expect(codeOf(next)).toBe(answer);
      }
    },
  );

  it('is not possible for what a seller of theirs has published', async () => {
    const staff = await tools.addBidder();
    await api.addStaff(shop.sellerId, staff.person);
    const owner = { person: shop.owner, card: await giveCard(api, shop.owner) };
    const itemId = await tools.addCopy(shop.sellerId, cardId, { visibility: 'private' });
    await tools.addCopy(shop.sellerId, cardId, { grade: '9' });
    expect(codeOf(await tools.place(staff, cardId))).toBe('201'); // a private one is nobody's business
    await change(itemId, { visibility: 'teaser' });
    const live = await api.addCard();
    await tools.addCopy(shop.sellerId, live);
    for (const who of [owner, staff]) {
      for (const id of [cardId, live]) {
        expect(codeOf(await tools.place(who, id))).toBe('409 own_item');
      }
    }
  });

  it('is an offer instead, when someone sells it for that price or less', async () => {
    const itemId = await tools.addCopy(shop.sellerId, cardId, { priceCents: 10_000 });
    const dearer = await tools.addCopy(shop.sellerId, cardId, { priceCents: 10_001 });
    const response = await tools.place(anna, cardId);
    expect(errorOf(response)).toMatchObject({
      code: 'listed_for_less',
      details: [{ path: '/itemId', issue: itemId }],
    });
    // Nobody can buy these online now.
    const cases: Partial<typeof items.$inferInsert>[] = [
      { visibility: 'teaser' },
      { visibility: 'next_show' },
      { ships: false },
      { priceCents: null },
      { grade: '9' },
      { saleState: 'sold' },
    ];
    const before = { visibility: 'live', ships: true, priceCents: 10_000, ...SLAB } as const;
    for (const values of cases) {
      await change(itemId, { ...before, saleState: 'available', ...values });
      const other = await tools.addBidder();
      expect([values, codeOf(await tools.place(other, cardId))]).toEqual([values, '201']);
    }
    await change(itemId, { ...before, saleState: 'available' });
    await api.holdItem(itemId);
    expect(codeOf(await tools.place(await tools.addBidder(), cardId))).toBe('201');
    // Nor can someone who has blocked the seller, or was blocked. They would get no offer through.
    await change(itemId, { saleState: 'sold' });
    await change(dearer, { priceCents: 1 });
    for (const isBySeller of [true, false]) {
      const other = await tools.addBidder();
      const two = [shop.owner.id, other.person.id] as const;
      const [blockerId, blockedId] = isBySeller ? two : two.toReversed();
      if (blockerId === undefined || blockedId === undefined) throw new Error('Nobody');
      expect(codeOf(await tools.place(other, cardId))).toBe('409 listed_for_less');
      await api.db.insert(blocks).values({ blockerId, blockedId });
      expect(codeOf(await tools.place(other, cardId))).toBe('201');
    }
    await api.db.update(users).set({ verificationLevel: 1 }).where(eq(users.id, shop.owner.id));
    expect(codeOf(await tools.place(await tools.addBidder(), cardId))).toBe('201');
  });

  it('stays within what a card can pay, and what one person can promise', async () => {
    const { openCentsPerBuyer, openPerBuyer } = businessConfig.bids;
    expect(openCentsPerBuyer).toBe(1_000_000);
    expect(codeOf(await tools.place(anna, cardId, { amountCents: 49 }))).toBe('409 too_small');
    const tooLarge = { amountCents: 100_000_000 };
    expect(codeOf(await tools.place(anna, cardId, tooLarge))).toBe('409 too_large');
    // $10,000 in all, and not a cent more.
    const over = { amountCents: 1_000_001 };
    expect(codeOf(await tools.place(anna, cardId, over))).toBe('409 bids_too_high');
    const high = await tools.addBid(anna, cardId, { amountCents: 500_000 });
    const second = await api.addCard();
    const rest = { amountCents: 500_001 };
    expect(codeOf(await tools.place(anna, second, rest))).toBe('409 bids_too_high');
    expect(codeOf(await tools.place(anna, second, { amountCents: 500_000 }))).toBe('201');
    // The one that is replaced does not count.
    const change = (amountCents: number) =>
      tools.place(anna, cardId, { amountCents, replacesBidId: high.id });
    expect(codeOf(await change(500_001))).toBe('409 bids_too_high');
    expect(codeOf(await change(499_999))).toBe('201');

    const ben = await tools.addBidder();
    let last = await tools.addBid(ben, cardId, { amountCents: 100 });
    for (let count = 1; count < openPerBuyer; count += 1) {
      await tools.addBid(ben, await api.addCard(), { amountCents: 100 });
    }
    expect(codeOf(await tools.place(ben, await api.addCard()))).toBe('409 too_many_bids');
    last = await tools.addBid(ben, cardId, { amountCents: 101, replacesBidId: last.id });
    expect(last.status).toBe('open');
  });

  it('has a name or none, like all other open bids of the same person', async () => {
    const [first, second] = [await tools.addBid(anna, cardId), await api.addCard()];
    const named = { isAnonymous: false };
    expect(codeOf(await tools.place(anna, second, named))).toBe('409 mixed_names');
    // The one that changes sides does not count.
    const changed = await tools.addBid(anna, cardId, { ...named, replacesBidId: first.id });
    expect(codeOf(await tools.place(anna, second))).toBe('409 mixed_names');
    await tools.post(anna.person, `/bids/${changed.id}/withdraw`);
    expect(codeOf(await tools.place(anna, second))).toBe('201');
  });

  it('is saved once when a phone sends it again, also when the payment provider is away by then', async () => {
    const body = { clientId: randomUUID(), amountCents: 700 };
    const sent = await tools.addBid(anna, cardId, body);
    api.payments.isDown = true;
    const again = await tools.place(anna, cardId, { ...body, paymentMethodId: 'pm_gone' });
    expect([again.statusCode, again.json()]).toEqual([200, sent]);
    api.payments.isDown = false;
    const other = await tools.place(await tools.addBidder(), cardId, body);
    expect(other.statusCode).toBe(201); // the same id from someone else is another bid
    expect(other.json<BidBody>().id).not.toBe(sent.id);
  });

  it('can follow one whose time is up, although nobody has written that down', async () => {
    const old = await tools.addBid(anna, cardId);
    expect(codeOf(await tools.place(anna, cardId))).toBe('409 bid_open');
    await api.db.update(bids).set({ expiresAt: new Date() }).where(eq(bids.id, old.id));
    const isOver = { status: 'expired', endedBecause: 'time', shownFrom: null };
    expect((await listOwn(anna, 'tab=closed')).bids).toMatchObject([{ id: old.id, ...isOver }]);
    expect(await isIn(old.id, 'open')).toBe(false);
    expect(codeOf(await tools.place(anna, cardId, { replacesBidId: old.id }))).toBe(
      '409 bid_closed',
    );
    expect(codeOf(await tools.place(anna, cardId))).toBe('201');
    expect(await rowOf(old.id)).toMatchObject({ status: 'expired', endedBecause: 'time' });
    expect(await tools.newsOf(anna.person)).toMatchObject([{ kind: 'bid_ended', refId: old.id }]);
  });
});
const rowOfUser = async (id: string) =>
  (await api.db.select().from(users).where(eq(users.id, id)))[0];

describe('a change', () => {
  it('of the amount or the name is a new bid, and the old one is over', async () => {
    const old = await tools.addBid(anna, cardId);
    const body = { replacesBidId: old.id, amountCents: 11_000, clientId: randomUUID() };
    const made = await tools.addBid(anna, cardId, body);
    expect(made.id).not.toBe(old.id);
    expect(await rowOf(old.id)).toMatchObject({ status: 'withdrawn', endedBecause: 'replaced' });
    expect((await tools.place(anna, cardId, body)).json()).toEqual(made); // sent again
    const { clientId: _clientId, ...without } = body;
    expect(codeOf(await tools.place(anna, cardId, without))).toBe('409 bid_closed');
    // Whoever still sees the old one must not believe that nothing is open any more.
    const withdraw = await tools.post(anna.person, `/bids/${old.id}/withdraw`);
    expect(codeOf(withdraw)).toBe('409 bid_closed');
    expect((await listOwn(anna, 'tab=open')).bids.map(({ id }) => id)).toEqual([made.id]);
  });

  it('to the same terms only gives the same bid its full time and the new card', async () => {
    const bid = await tools.addBid(anna, cardId);
    await api.db
      .update(bids)
      .set({ expiresAt: minutesFromNow(60) })
      .where(eq(bids.id, bid.id));
    const other = api.payments.addCard((await rowOfUser(anna.person.id))?.providerCustomerId ?? '');
    const again = { replacesBidId: bid.id, paymentMethodId: other };
    const response = await tools.place(anna, cardId, again);
    const renewed = response.json<BidBody>();
    expect([response.statusCode, renewed.id, hoursTo(renewed.expiresAt)]).toEqual([
      200,
      bid.id,
      48,
    ]);
    expect((await rowOf(bid.id))?.paymentMethodRef).toBe(other);
    expect(await api.db.$count(bids, eq(bids.buyerId, anna.person.id))).toBe(1);
  });

  it('is only for an own bid for the same thing', async () => {
    const [mine, foreign] = [
      await tools.addBid(anna, cardId),
      await tools.addBid(await tools.addBidder(), cardId),
    ];
    for (const replacesBidId of [foreign.id, randomUUID()]) {
      expect(codeOf(await tools.place(anna, await api.addCard(), { replacesBidId }))).toBe(
        '404 not_found',
      );
    }
    const nine = { slab: { ...SLAB, grade: '9' }, replacesBidId: mine.id };
    expect(codeOf(await tools.place(anna, cardId, nine))).toBe('404 not_found');
    expect((await rowOf(mine.id))?.status).toBe('open');
    expect((await rowOf(foreign.id))?.status).toBe('open');
  });

  it('never touches the bid of someone else for the same card and grade', async () => {
    const theirs = await tools.addBid(await tools.addBidder(), cardId);
    const before = await rowOf(theirs.id);
    for (const terms of [{}, { amountCents: 11_000 }, { isAnonymous: false }]) {
      const answer = await tools.place(anna, cardId, { ...terms, replacesBidId: theirs.id });
      expect([terms, codeOf(answer)]).toEqual([terms, '404 not_found']);
    }
    expect(await rowOf(theirs.id)).toEqual(before);
    expect(await api.db.$count(bids, eq(bids.buyerId, anna.person.id))).toBe(0);
  });
});

it.each([
  ['its name and kind', '887521124350', { name: 'Heritage', boxType: 'blaster' }],
  ['only its sport', '887521555550', { sport: 'football' }],
])('a bid for a box ends when its seller corrects %s', async (_what, upc, right) => {
  const { source: _source, searchWords: _searchWords, ...typed } = BOX;
  const box = { ...typed, upc };
  const added = await tools.post(shop.owner, '/items', { sealedProduct: box, ships: true });
  const { id: itemId, sealedProduct } = added.json<{ id: string; sealedProduct: { id: string } }>();
  await api.addPhoto(itemId);
  await tools.post(shop.owner, '/items/bulk', { itemIds: [itemId], visibility: 'live' });
  const forBox = { cardId: undefined, slab: undefined, sealedProductId: sealedProduct.id };
  const bid = await tools.addBid(anna, cardId, forBox);
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  const correction = { version: item?.version, sealedProduct: { ...box, ...right } };
  const corrected = await api.call(shop.owner, 'PATCH', `/v1/items/${itemId}`, correction);
  expect(codeOf(corrected)).toBe('200');
  expect(await rowOf(bid.id)).toMatchObject({ status: 'expired', endedBecause: 'card_corrected' });
  expect(codeOf(await tools.accept(shop.owner, bid.id, itemId))).toBe('409 bid_closed');
});

describe('a withdrawal', () => {
  it('ends the bid once, and only for its bidder', async () => {
    const bid = await tools.addBid(anna, cardId);
    const withdraw = (who = anna) => tools.post(who.person, `/bids/${bid.id}/withdraw`);
    expect(codeOf(await withdraw(await tools.addBidder()))).toBe('404 not_found');
    expect((await rowOf(bid.id))?.status).toBe('open');
    const [first, second] = [await withdraw(), await withdraw()];
    expect(first.json()).toMatchObject({ status: 'withdrawn', endedBecause: 'by_bidder' });
    expect([first.statusCode, second.statusCode, second.json()]).toEqual([200, 200, first.json()]);
    expect(await isIn(bid.id, 'closed')).toBe(true);
    const unknown = await tools.post(anna.person, `/bids/${randomUUID()}/withdraw`);
    expect(codeOf(unknown)).toBe('404 not_found');
  });

  it('comes too late for a bid that was accepted or whose time is up', async () => {
    const [sold, over] = [
      await tools.addBid(anna, cardId),
      await tools.addBid(anna, await api.addCard()),
    ];
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    expect(codeOf(await tools.accept(shop.owner, sold.id, itemId))).toBe('200');
    await api.db.update(bids).set({ expiresAt: new Date() }).where(eq(bids.id, over.id));
    for (const { id } of [sold, over]) {
      const late = await tools.post(anna.person, `/bids/${id}/withdraw`);
      expect(codeOf(late)).toBe('409 bid_closed');
    }
  });
});

it('one`s own bids come in pages, the newest first', async () => {
  const made: string[] = [];
  for (let count = 0; count < 5; count += 1) {
    made.unshift((await tools.addBid(anna, await api.addCard())).id);
  }
  const seen: string[] = [];
  let query = 'tab=open&limit=2';
  for (;;) {
    const page = await listOwn(anna, query);
    expect(page.bids.length).toBeLessThanOrEqual(2);
    seen.push(...page.bids.map(({ id }) => id));
    if (page.next === null) break;
    query = `tab=open&limit=2&after=${page.next}`;
  }
  expect(seen).toEqual(made);
  expect((await listOwn(anna, 'tab=closed')).bids).toEqual([]);
  const wrong = await api.call(anna.person, 'GET', '/v1/bids?tab=open&after=x');
  expect(codeOf(wrong)).toBe('400 invalid_request');
});

it('a card that an open bid would be charged to cannot be removed', async () => {
  const bid = await tools.addBid(anna, cardId);
  const remove = () => api.call(anna.person, 'DELETE', `/v1/me/payment-methods/${anna.card}`);
  expect(codeOf(await remove())).toBe('409 in_use');
  await tools.post(anna.person, `/bids/${bid.id}/withdraw`);
  expect(codeOf(await remove())).toBe('204');
});

describe('a seller who accepts', () => {
  it('has sold the item, and the deal is one like any other', async () => {
    const itemId = await tools.addCopy(shop.sellerId, cardId, { serial: '12/99' });
    const other = await api.addOffer(itemId);
    const bid = await tools.addBid(anna, cardId, { amountCents: 5_000 });
    const response = await tools.accept(shop.owner, bid.id, itemId);
    expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
    const offer = response.json<OfferView>();
    expect(offer).toMatchObject({
      you: 'seller',
      other: { handle: anna.person.handle },
      itemId,
      channel: 'online',
      amountCents: 5_000,
      shippingPaidBy: 'seller',
      madeBy: 'buyer',
      status: 'accepted',
      isYourTurn: false,
      bidId: bid.id,
      hold: { isActive: true, expiresAt: null },
      sale: { state: 'reserved', paymentState: 'processing' },
      youGetCents: 4_800, // the free plan keeps 4%
      handledBy: { handle: shop.owner.handle },
      threadId: expect.any(String) as string,
    });
    // Sent again, nothing changes.
    const again = await tools.accept(shop.owner, bid.id, itemId);
    expect([again.statusCode, again.json()]).toEqual([200, offer]);
    expect((await listOwn(anna, 'tab=closed')).bids).toMatchObject([
      { id: bid.id, status: 'accepted', offerId: offer.id },
    ]);
    const [row] = await api.db.select().from(offers).where(eq(offers.id, other));
    expect(row).toMatchObject({ status: 'expired', expiredBecause: 'other_accepted' });
    const [sale] = await api.db.select().from(sales).where(eq(sales.offerId, offer.id));
    expect(sale).toMatchObject({ isAnonymous: true, buyerId: anna.person.id, priceCents: 5_000 });

    const history = await api.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, bid.id))
      .orderBy(asc(auditLog.createdAt));
    expect(history[1]).toMatchObject({
      actorId: shop.owner.id,
      action: 'bid.accepted',
      before: { status: 'open' },
      after: { status: 'accepted', itemId, offerId: offer.id },
    });
    expect(await tools.newsOf(anna.person)).toEqual([
      { kind: 'bid_accepted', groupId: bid.id, refId: offer.id, sellerId: null },
    ]);
    expect(await tools.newsOf(shop.owner)).toEqual([]);
    // Both find it among their deals, and neither can take it back as an offer.
    for (const person of [anna.person, shop.owner]) {
      const deals = await api.call(person, 'GET', '/v1/deals?tab=pending');
      expect(deals.json()).toMatchObject({ deals: [{ id: offer.id, bidId: bid.id }] });
    }
    const withdraw = await tools.post(anna.person, `/offers/${offer.id}/withdraw`);
    expect(codeOf(withdraw)).toBe('409 offer_closed');
  });

  it('ends an offer of the bidder for the same item, and they do not read that someone else has it', async () => {
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    const other = await api.addPerson();
    const own = await api.addOffer(itemId, { buyerId: anna.person.id });
    await api.addOffer(itemId, { buyerId: other.id });
    const bid = await tools.addBid(anna, cardId);
    expect(codeOf(await tools.accept(shop.owner, bid.id, itemId))).toBe('200');
    const ended = await api.call(anna.person, 'GET', `/v1/offers/${own}`);
    expect(ended.json()).toMatchObject({ status: 'expired', expiredBecause: 'other_accepted' });
    const newsOf = async (who: Person) => {
      const response = await api.call(who, 'GET', '/v1/notifications');
      const { notifications } = response.json<{ notifications: { text: string }[] }>();
      return notifications.map(({ text }) => text);
    };
    expect(await newsOf(anna.person)).toEqual(['Your bid was accepted']);
    expect(await newsOf(other)).toEqual(['An offer is over']);
  });

  it('can be the staff, who learn nothing of the fees', async () => {
    const staff = await api.addPerson();
    await api.addStaff(shop.sellerId, staff);
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    const bid = await tools.addBid(anna, cardId, { isAnonymous: false });
    await tools.passHour();
    const [listed] = (await tools.listFor(staff)).bids;
    expect(listed).toMatchObject({ bidder: { handle: anna.person.handle }, youGetCents: null });
    const offer = (await tools.accept(staff, bid.id, itemId)).json<OfferView>();
    expect(offer).toMatchObject({ youGetCents: null, handledBy: { handle: staff.handle } });
    const [sale] = await api.db.select().from(sales).where(eq(sales.offerId, offer.id));
    expect(sale).toMatchObject({ isAnonymous: false, soldBy: staff.id });
  });

  it('is refused for an item that does not fit, before anything is said about the bid', async () => {
    const { id } = await tools.addBid(anna, cardId);
    const refusalOf = async (values: Partial<typeof items.$inferInsert>) => {
      const itemId = await tools.addCopy(shop.sellerId, cardId, values);
      return { itemId, code: codeOf(await tools.accept(shop.owner, id, itemId)) };
    };
    const [other, held] = [await api.addCard(), await tools.addCopy(shop.sellerId, cardId)];
    await api.holdItem(held);
    const cases = async () => [
      (await refusalOf({ cardId: other })).code,
      (await refusalOf({ grade: '9' })).code,
      (await refusalOf({ grader: 'SGC' })).code,
      (await refusalOf({ grader: null, grade: null, certNumber: null })).code,
      codeOf(await tools.accept(shop.owner, id, held)),
      (await refusalOf({ visibility: 'private' })).code,
      (await refusalOf({ visibility: 'next_show' })).code,
      (await refusalOf({ ships: false })).code,
      (await refusalOf({ priceCents: 9_999 })).code,
    ];
    const expected = [
      ...Array.from({ length: 4 }, () => '409 other_card'),
      '409 on_hold',
      ...Array.from({ length: 3 }, () => '409 not_sold_online'),
      '409 above_price',
    ];
    expect(await cases()).toEqual(expected);
    // Nor do they learn that it is over before everyone does, not even with an item that they could sell.
    await tools.passHour();
    await tools.post(anna.person, `/bids/${id}/withdraw`);
    expect(await cases()).toEqual(expected);
    expect((await refusalOf({ priceCents: 10_000 })).code).toBe('409 bidder_not_ready');
    await tools.passHour();
    expect(await cases()).toEqual(expected);
    expect((await refusalOf({ priceCents: 10_000 })).code).toBe('409 bid_closed');
    await api.db.update(users).set({ verificationLevel: 1 }).where(eq(users.id, shop.owner.id));
    expect((await refusalOf({})).code).toBe('409 not_sold_online');
  });

  it('cannot sell what we have taken down, and does not read that it should be published', async () => {
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    const { id } = await tools.addBid(anna, cardId);
    await tools.passHour();
    const admin = await api.addPerson({}, { isAdmin: true });
    const removal = { reason: 'fake', note: 'The label is not real' };
    const removed = await tools.post(admin, `/admin/items/${itemId}/removal`, removal);
    expect(codeOf(removed)).toBe('201');
    const look = async () => [
      (await tools.listFor(shop.owner)).bids[0]?.items[0]?.refusal,
      codeOf(await tools.accept(shop.owner, id, itemId)),
    ];
    expect(await look()).toEqual(['removed', '409 removed']);
    await api.holdItem(itemId); // it does not help to wait until this is over
    expect(await look()).toEqual(['removed', '409 removed']);
  });

  it('reads why another item with that certificate cannot be sold when they publish it', async () => {
    const certNumber = '55555555';
    const itemId = await tools.addCopy(shop.sellerId, cardId, { certNumber });
    const other = { certNumber, visibility: 'private' } as const;
    const otherId = await tools.addCopy(shop.sellerId, cardId, other);
    const { id } = await tools.addBid(anna, cardId);
    const admin = await api.addPerson({}, { isAdmin: true });
    const removal = { reason: 'fake', note: 'The label is not real' };
    await tools.post(admin, `/admin/items/${itemId}/removal`, removal);
    expect(codeOf(await tools.accept(shop.owner, id, otherId))).toBe('409 not_sold_online');
    const publish = { itemIds: [otherId], visibility: 'live' };
    const { refused } = (await tools.post(shop.owner, '/items/bulk', publish)).json<{
      refused: unknown[];
    }>();
    expect(refused).toEqual([expect.objectContaining({ itemId: otherId, reason: 'removed' })]);
  });

  it('needs an item of their own and a bid that exists', async () => {
    const bid = await tools.addBid(anna, cardId);
    const [mine, foreign] = [
      await tools.addCopy(shop.sellerId, cardId),
      await tools.addCopy((await tools.addShop()).sellerId, cardId),
    ];
    for (const [bidId, itemId] of [
      [bid.id, foreign],
      [bid.id, randomUUID()],
      [randomUUID(), mine],
    ] as const) {
      expect(codeOf(await tools.accept(shop.owner, bidId, itemId))).toBe('404 not_found');
    }
  });

  it('cannot take their own bid, nor a second time the bid of someone else', async () => {
    const staff = await tools.addBidder();
    const own = await tools.addBid(staff, cardId);
    await api.addStaff(shop.sellerId, staff.person);
    const [first, second] = [
      await tools.addCopy(shop.sellerId, cardId),
      await tools.addCopy(shop.sellerId, cardId),
    ];
    expect(codeOf(await tools.accept(staff.person, own.id, first))).toBe('409 own_bid');
    await api.db.delete(sellerMembers).where(eq(sellerMembers.userId, staff.person.id));
    expect(codeOf(await tools.accept(shop.owner, own.id, first))).toBe('200');
    expect(codeOf(await tools.accept(shop.owner, own.id, second))).toBe('409 bid_closed');
  });
});

describe('the bids for what a seller has', () => {
  const bidsFor = async (query = '') => tools.listFor(shop.owner, query);

  it('are those for items that are not sold, also private ones, and say what stands in the way', async () => {
    const sold = await api.addCard();
    const soldItem = await tools.addCopy(shop.sellerId, sold);
    await api.addOnlineSale(soldItem);
    const [privateOne, tooCheap, held, free] = [
      await tools.addCopy(shop.sellerId, cardId, { visibility: 'private' }),
      await tools.addCopy(shop.sellerId, cardId, { priceCents: 9_999 }),
      await tools.addCopy(shop.sellerId, cardId),
      await tools.addCopy(shop.sellerId, cardId, { serial: '1/5', priceCents: 10_000 }),
    ];
    await api.holdItem(held);
    await tools.addCopy(shop.sellerId, cardId, { grade: '9' });
    // Her bids are older than the price that would have sent her to the item.
    const bid = await api.addBid({ cardId, buyerId: anna.person.id, title: 'An old title' });
    await api.addBid({ cardId: sold });
    await api.addBid({ cardId, grade: '8' });
    expect(await bidsFor()).toEqual({
      bids: [
        {
          id: bid,
          cardId,
          sealedProductId: null,
          slab: SLAB,
          title: '2024 Topps Chrome #1 Shohei Ohtani (base) PSA 10',
          amountCents: 10_000,
          currency: 'USD',
          bidder: null,
          youGetCents: 9_600,
          items: [
            [free, null],
            [privateOne, 'not_sold_online'],
            [tooCheap, 'above_price'],
            [held, 'on_hold'],
          ].map(([id, refusal]) => expect.objectContaining({ id, refusal }) as object),
        },
      ],
      total: 1,
      next: null,
    });
    expect((await bidsFor()).bids[0]?.items[0]).toEqual({
      id: free,
      serial: '1/5',
      certNumber: expect.any(String) as string,
      visibility: 'live',
      priceCents: 10_000,
      refusal: null,
    });
    expect((await bidsFor(`?itemId=${held}`)).bids[0]?.items).toHaveLength(1);
    expect((await bidsFor(`?itemId=${soldItem}`)).total).toBe(0);
    expect((await bidsFor(`?itemId=${randomUUID()}`)).total).toBe(0);
  });

  it('name ten items at most, and what is left after the fees of the plan', async () => {
    const paid = await tools.addShop({ plan: 'team' });
    for (let count = 0; count < 11; count += 1) await tools.addCopy(paid.sellerId, cardId);
    await api.addBid({ cardId });
    const listed = async () => (await tools.listFor(paid.owner)).bids[0];
    expect((await listed())?.items).toHaveLength(10);
    expect((await listed())?.youGetCents).toBe(9_680); // only 2.9% and 30 cents
    // Live and with shipping, but the payout check of the owner is over.
    await api.db.update(users).set({ verificationLevel: 1 }).where(eq(users.id, paid.owner.id));
    const refusals = (await listed())?.items.map(({ refusal }) => refusal);
    expect(new Set(refusals)).toEqual(new Set(['not_sold_online']));
  });

  it('come in pages, the highest first, and leave out their own', async () => {
    await tools.addCopy(shop.sellerId, cardId, { visibility: 'private' });
    const amounts = [500, 700, 700, 700, 900];
    for (const amountCents of amounts) await api.addBid({ cardId, amountCents });
    await api.addBid({ cardId, amountCents: 800, buyerId: shop.owner.id });
    const seen: { id: string; amountCents: number }[] = [];
    let query = '?limit=2';
    for (;;) {
      const page = await bidsFor(query);
      expect(page.total).toBe(amounts.length);
      seen.push(...page.bids);
      if (page.next === null) break;
      query = `?limit=2&after=${page.next}`;
    }
    expect(seen.map(({ amountCents }) => amountCents)).toEqual(amounts.toReversed());
    expect(new Set(seen.map(({ id }) => id)).size).toBe(amounts.length);
    for (const after of ['x', `9999999999_${randomUUID()}`]) {
      const wrong = await api.call(shop.owner, 'GET', `/v1/seller/bids?after=${after}`);
      expect(codeOf(wrong)).toBe('400 invalid_request');
    }
  });

  it('belong to one seller at a time', async () => {
    await api.addStaff((await tools.addShop()).sellerId, shop.owner);
    const ask = (query: string) => api.call(shop.owner, 'GET', `/v1/seller/bids${query}`);
    expect(codeOf(await ask(''))).toBe('400 seller_required');
    expect(codeOf(await ask(`?sellerId=${shop.sellerId}`))).toBe('200');
    expect(codeOf(await ask(`?sellerId=${randomUUID()}`))).toBe('404 not_found');
  });
});
