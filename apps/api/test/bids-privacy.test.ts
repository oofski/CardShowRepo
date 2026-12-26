import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { addresses, bids, blocks, isBidOpen, sales, sellerMembers, users } from '@app/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import {
  type Bidder,
  type BidBody,
  bidTools,
  type SellerBids,
  type Shop,
  waitForRoomInTheHour,
} from './bids-scene.ts';
import { createSteps, type Steps } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, errorOf } from './test-deals.ts';

let api: TestApi;
let steps: Steps;
let tools: ReturnType<typeof bidTools>;
let shop: Shop;
let admin: Person;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api);
  tools = bidTools(api);
  admin = await api.addPerson({}, { isAdmin: true });
});
afterAll(async () => {
  await steps.close();
  await api.close();
});
beforeEach(async () => {
  await waitForRoomInTheHour();
  shop = await tools.addShop();
}, 30_000);
afterEach(() => tools.throwReported());

interface PublicBids {
  count: number;
  highest: { amountCents: number; bidder: { handle: string; displayName: string } | null }[];
}
/** The bids on the page of a card, by grade, as anyone gets them. */
async function bidsOn(cardId: string): Promise<PublicBids[]> {
  const response = await api.call(undefined, 'GET', `/v1/cards/${cardId}/market`);
  expect(response.statusCode).toBe(200);
  const { grades } = response.json<{ grades: { bids: PublicBids }[] }>();
  return grades.map(({ bids: shown }) => shown).filter(({ count }) => count > 0);
}
const pageOf = async (cardId: string) => JSON.stringify(await bidsOn(cardId));
const listFor = async (who: Person) => JSON.stringify(await tools.listFor(who, '?limit=100'));
/** A refusal without the id of its request, which is new each time. */
const refusalOf = async (bidId: string, itemId: string) => {
  const response = await tools.accept(shop.owner, bidId, itemId);
  const { requestId: _requestId, ...error } = errorOf(response) as { requestId?: string };
  return { status: response.statusCode, error };
};
const suspend = (person: Person) => tools.suspend(admin, person);

describe('the seller', () => {
  /** Two bids of someone who is easy to find in an answer, and two copies of the seller for them. */
  async function hide() {
    const name = { handle: `canary_${randomUUID().slice(0, 8)}`, displayName: 'Canary Person' };
    const secret = await tools.addBidder('works', name);
    const home = { line1: '4711 Canary Street' };
    await api.db.update(addresses).set(home).where(eq(addresses.userId, secret.person.id));
    const [first, second] = [await api.addCard(), await api.addCard()];
    const [bid, other] = [
      await tools.addBid(secret, first),
      await tools.addBid(secret, second, { amountCents: 9_000 }),
    ];
    const itemId = await tools.addCopy(shop.sellerId, first);
    await tools.addCopy(shop.sellerId, second);
    await tools.passHour();
    const { providerCustomerId } =
      (await api.db.select().from(users).where(eq(users.id, secret.person.id)))[0] ?? {};
    const traces = [secret.person.id, secret.person.email, secret.person.phone, secret.card];
    const words = ['canary_', 'Canary', ...traces, String(providerCustomerId)];
    const findIn = (text: string) => words.filter((word) => text.includes(String(word)));
    return { secret, cards: [first, second], bid, other, itemId, findIn };
  }
  /** All that can be in the way on the side of the bidder, and how each of them begins and ends. */
  async function obstaclesOf(person: Person) {
    const { id } = person;
    const isTheirs = eq(users.id, id);
    const bought = await tools.addCopy((await tools.addShop()).sellerId, await api.addCard());
    const obstacles: Record<string, [() => Promise<unknown>, () => Promise<unknown>]> = {
      'they have blocked the seller': [
        () => api.db.insert(blocks).values({ blockerId: id, blockedId: shop.owner.id }),
        () => api.db.delete(blocks),
      ],
      'they work there': [
        () => api.addStaff(shop.sellerId, person),
        () => api.db.delete(sellerMembers).where(eq(sellerMembers.userId, id)),
      ],
      'they have lost their level': [
        () => api.db.update(users).set({ verificationLevel: 0 }).where(isTheirs),
        () => api.db.update(users).set({ verificationLevel: 1 }).where(isTheirs),
      ],
      'they have no address': [
        () =>
          api.database.query('update app.addresses set replaced_at = now() where user_id = $1', [
            id,
          ]),
        () => api.addAddress(id),
      ],
      'they have not paid for something': [
        () => api.addOnlineSale(bought, { buyerId: id, state: 'reserved', paymentState: 'failed' }),
        () =>
          api.db
            .update(sales)
            .set({ paymentState: 'processing', paymentProblem: null })
            .where(eq(sales.buyerId, id)),
      ],
      // Their bids end with it. This is the moment before that.
      'they are suspended': [
        () => api.db.update(users).set({ status: 'suspended' }).where(isTheirs),
        () => api.db.update(users).set({ status: 'active' }).where(isTheirs),
      ],
    };
    return obstacles;
  }
  /** Each way in which a bid can end without a sale. */
  const ENDS: Record<string, (secret: Bidder, bidId: string, cardId: string) => Promise<unknown>> =
    {
      withdrawn: ({ person }, bidId) => tools.post(person, `/bids/${bidId}/withdraw`),
      replaced: (secret, replacesBidId, cardId) =>
        tools.addBid(secret, cardId, { replacesBidId, amountCents: 11_000 }),
      suspended: ({ person }) => suspend(person),
      'over by the clock': (_secret, bidId) =>
        api.db.update(bids).set({ expiresAt: new Date() }).where(eq(bids.id, bidId)),
    };

  it('reads nothing about an anonymous bidder before they accept, and only about this bid after it', async () => {
    const { secret, cards, bid, other, itemId, findIn } = await hide();
    const [page, list] = [await Promise.all(cards.map(pageOf)), await listFor(shop.owner)];
    expect([...page, list].flatMap(findIn)).toEqual([]);
    // Two bids of one person have nothing in common but what the person has typed.
    const [one, two] = (JSON.parse(list) as SellerBids).bids;
    expect(
      Object.entries(one ?? {}).filter(([key, value]) => Reflect.get(two ?? {}, key) === value),
    ).toEqual([
      ['sealedProductId', null],
      ['title', one?.title],
      ['currency', 'USD'],
      ['bidder', null],
    ]);
    const offer = (await tools.accept(shop.owner, bid.id, itemId)).json<OfferView>();
    expect(offer.other).toMatchObject({
      handle: secret.person.handle,
      displayName: 'Canary Person',
    });
    expect(JSON.stringify(offer)).not.toContain('Canary Street'); // that comes with the payment
    // Nobody else learns it, and this seller not of the other bid.
    const left = await tools.listFor(shop.owner);
    expect(left.bids.find(({ id }) => id === other.id)?.bidder).toBeNull();
    expect((await Promise.all(cards.map(pageOf))).flatMap(findIn)).toEqual([]);
    const jobs = await api.database.query('select data::text from pgboss.job');
    expect(jobs.flatMap(({ data }) => findIn(String(data)))).toEqual([]);
    const [sale] = await api.db.select().from(sales).where(eq(sales.buyerId, secret.person.id));
    expect(sale?.isAnonymous).toBe(true);
  });

  it('gets one answer, word for word, whatever is in the way on the side of the bidder', async () => {
    const { secret, bid, itemId, findIn } = await hide();
    const list = await listFor(shop.owner);
    const obstacles = await obstaclesOf(secret.person);
    const answers = new Map<string, unknown>();
    for (const [reason, [begin, end]] of Object.entries(obstacles)) {
      await begin();
      const refusal = await refusalOf(bid.id, itemId);
      expect(findIn(JSON.stringify(refusal))).toEqual([]);
      answers.set(reason, refusal);
      expect([reason, await listFor(shop.owner)]).toEqual([reason, list]);
      await end();
    }
    const refusal = {
      status: 409,
      error: { code: 'bidder_not_ready', message: 'This bid cannot be accepted at the moment' },
    };
    const same = Object.keys(obstacles).map((reason) => [reason, refusal] as const);
    expect([...answers]).toEqual(same);
    expect(codeOf(await tools.accept(shop.owner, bid.id, itemId))).toBe('200');
  });

  it('hears nothing for free about when a bid ends, before everyone sees it', async () => {
    for (const [name, end] of Object.entries(ENDS)) {
      const { secret, cards, bid, itemId } = await hide();
      // Now the accept can never succeed, so asking costs nothing.
      const block = { blockerId: secret.person.id, blockedId: shop.owner.id };
      await api.db.insert(blocks).values(block);
      const look = async () => [await listFor(shop.owner), await refusalOf(bid.id, itemId)];
      const before = await look();
      expect(before[1]).toMatchObject({ error: { code: 'bidder_not_ready' } });
      await end(secret, bid.id, cards[0] ?? '');
      expect(await isOpen(bid.id)).toBe(false);
      expect([name, ...(await look())]).toEqual([name, ...before]);
      await tools.passHour();
      const [list, refusal] = await look();
      expect(list).not.toContain(bid.id);
      expect([name, refusal]).toMatchObject([name, { error: { code: 'bid_closed' } }]);
    }
  });

  // Asking is free then, and all bids of one person would change their answer together.
  it.each(Object.entries(ENDS))(
    'cannot ask a bid that is over about its bidder, neither before everyone sees that nor later: %s',
    async (_name, end) => {
      const { secret, cards, bid, itemId } = await hide();
      await end(secret, bid.id, cards[0] ?? '');
      expect(await isOpen(bid.id)).toBe(false);
      for (const code of ['bidder_not_ready', 'bid_closed']) {
        const answer = await refusalOf(bid.id, itemId);
        expect(answer.error).toMatchObject({ code });
        for (const [obstacle, [begins, ends]] of Object.entries(await obstaclesOf(secret.person))) {
          await begins();
          expect([obstacle, await refusalOf(bid.id, itemId)]).toEqual([obstacle, answer]);
          await ends();
          expect([obstacle, await refusalOf(bid.id, itemId)]).toEqual([obstacle, answer]);
        }
        await tools.passHour();
      }
    },
  );

  it('does not hear that someone else has sold to the bid, before everyone sees it', async () => {
    const { cards, bid, itemId } = await hide();
    const other = await tools.addShop();
    const theirs = await tools.addCopy(other.sellerId, cards[0] ?? '');
    expect(codeOf(await tools.accept(other.owner, bid.id, theirs))).toBe('200');
    expect((await refusalOf(bid.id, itemId)).error).toMatchObject({ code: 'bidder_not_ready' });
    await tools.passHour();
    expect((await refusalOf(bid.id, itemId)).error).toMatchObject({ code: 'bid_closed' });
  });

  it('cannot find out who it is by blocking one person after the other', async () => {
    const secret = await tools.addBidder();
    const suspects = [secret, await tools.addBidder(), await tools.addBidder()];
    const about = await tools.addCopy(shop.sellerId, await api.addCard());
    // All of them have written to this seller once, so the seller can block them.
    const threads = new Map<Bidder, string>();
    for (const suspect of suspects) {
      const body = { itemId: about, body: 'Hello' };
      const opened = await tools.post(suspect.person, '/threads', body);
      threads.set(suspect, opened.json<{ thread: { id: string } }>().thread.id);
    }
    /** What the seller sees while one of them is blocked. */
    const tryWith = async (suspect: Bidder) => {
      const cardId = await api.addCard();
      const itemId = await tools.addCopy(shop.sellerId, cardId);
      const bid = await tools.addBid(secret, cardId);
      await tools.passHour();
      const before = await listFor(shop.owner);
      const blocked = await tools.post(shop.owner, '/blocks', { threadId: threads.get(suspect) });
      expect(blocked.statusCode).toBe(201);
      const isSame = (await listFor(shop.owner)) === before;
      const answer = codeOf(await tools.accept(shop.owner, bid.id, itemId));
      const { id } = blocked.json<{ id: string }>();
      await api.call(shop.owner, 'DELETE', `/v1/blocks/${id}`);
      return { isSame, answer };
    };
    const seen = [];
    for (const suspect of suspects) seen.push(await tryWith(suspect));
    expect(seen).toEqual(suspects.map(() => ({ isSame: true, answer: '200' })));
  });
});
const rowOf = async (bidId: string) =>
  (await api.db.select().from(bids).where(eq(bids.id, bidId)))[0];
const isOpen = async (bidId: string) =>
  (await api.db.$count(bids, and(eq(bids.id, bidId), isBidOpen))) > 0;

describe('a seller who reads names and does not sell', () => {
  /** Accepts a new bid with this item, and gives back the sale or the refusal. */
  async function sellTo(bidder: Bidder, itemId: string, cardId: string) {
    const { id } = await tools.addBid(bidder, cardId);
    const response = await tools.accept(shop.owner, id, itemId);
    return { code: codeOf(response), offer: response.json<OfferView>() };
  }
  const limit = businessConfig.bids.givenUpLimit;
  const longAgo = new Date(Date.now() - (businessConfig.bids.givenUpDays * 24 + 1) * 3_600_000);

  it('has to stop after two sales that they have cancelled', async () => {
    expect(limit).toBe(2);
    const [cardId, bidder] = [await api.addCard(), await tools.addBidder()];
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    for (let count = 0; count < limit; count += 1) {
      const { code, offer } = await sellTo(await tools.addBidder(), itemId, cardId);
      expect(code).toBe('200');
      const cancelled = await tools.post(shop.owner, `/sales/${offer.sale?.id ?? ''}/cancel`);
      expect(codeOf(cancelled)).toBe('200');
    }
    const bid = await tools.addBid(bidder, cardId);
    const tryAgain = async () => codeOf(await tools.accept(shop.owner, bid.id, itemId));
    expect(await tryAgain()).toBe('409 accepting_paused');
    // They could try all day, so they do not hear either that it is over before everyone sees it.
    await tools.post(bidder.person, `/bids/${bid.id}/withdraw`);
    expect(await tryAgain()).toBe('409 accepting_paused');
    // Offers go on: there the seller knows who it is before they accept.
    const body = { channel: 'online', amountCents: 100, paymentMethodId: bidder.card };
    const offer = await tools.post(bidder.person, `/items/${itemId}/offers`, body);
    const { id } = offer.json<{ id: string }>();
    expect(codeOf(await tools.post(shop.owner, `/offers/${id}/accept`))).toBe('200');
  });

  /** With a new item and a new bidder. "end" is what the seller does after the accept. */
  async function sellAnd(end: (sold: { itemId: string; offer: OfferView }) => Promise<unknown>) {
    const cardId = await api.addCard();
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    const { code, offer } = await sellTo(await tools.addBidder(), itemId, cardId);
    if (code === '200') await end({ itemId, offer });
    return code;
  }
  const markSold = async (itemId: string, more: Record<string, unknown> = {}) => {
    const body = { clientId: randomUUID(), priceCents: 9_000, showId: null, ...more };
    const sold = await tools.post(shop.owner, `/items/${itemId}/mark-sold`, body);
    expect(codeOf(sold)).toBe('201');
  };
  const sellAtTable = (to: 'the bidder' | 'someone else') =>
    sellAnd(({ itemId, offer }) =>
      markSold(itemId, to === 'the bidder' ? { offerId: offer.id } : {}),
    );
  const cancel = async (offer: OfferView) =>
    expect(codeOf(await tools.post(shop.owner, `/sales/${offer.sale?.id}/cancel`))).toBe('200');

  it('counts a sale at the table when it was to someone else', async () => {
    // The bidder has come and paid.
    for (let count = 0; count <= limit; count += 1) {
      expect(await sellAtTable('the bidder')).toBe('200');
    }
    for (let count = 0; count < limit; count += 1) {
      expect(await sellAtTable('someone else')).toBe('200');
    }
    expect(await sellAtTable('someone else')).toBe('409 accepting_paused');
  });

  it('has to stop too when one bidder after the other is said to have paid at the table', async () => {
    const { atTableLimit } = businessConfig.bids;
    expect(atTableLimit).toBe(5);
    for (let count = 0; count < atTableLimit + limit; count += 1) {
      expect([count, await sellAtTable('the bidder')]).toEqual([count, '200']);
    }
    expect(await sellAtTable('the bidder')).toBe('409 accepting_paused');
    const isOne = eq(sales.sellerId, shop.sellerId);
    await api.db.update(sales).set({ createdAt: longAgo }).where(isOne);
    expect(await sellAtTable('the bidder')).toBe('200');
  });

  it('is not to blame for a bidder who had not paid when they ended it', async () => {
    const cardId = await api.addCard();
    /** The first payment fails. Perhaps the bidder pays with another card before the seller ends it. */
    const sellUnpaid = async (
      payment: 'declined' | 'needsBuyer',
      end: (itemId: string, offer: OfferView) => Promise<unknown>,
      paysLater = false,
    ) => {
      const itemId = await tools.addCopy(shop.sellerId, cardId);
      const { person, card } = await tools.addBidder(payment);
      const { code, offer } = await sellTo({ person, card }, itemId, cardId);
      expect(code).toBe('200');
      const saleId = offer.sale?.id ?? '';
      await steps.step(saleId);
      if (paysLater) {
        const pay = await tools.post(person, `/sales/${saleId}/pay`);
        const { clientSecret } = pay.json<{ clientSecret: string }>();
        await api.payments.finishAsBuyer(clientSecret.split('_secret')[0] ?? '');
        await steps.step(saleId);
      }
      const [sale] = await api.db.select().from(sales).where(eq(sales.id, saleId));
      expect(sale?.paymentState).toBe(paysLater ? 'paid' : 'failed');
      await end(itemId, offer);
    };
    // They are not told whether the card was declined or the bank wants to ask the bidder.
    for (const payment of ['declined', 'needsBuyer'] as const) {
      await sellUnpaid(payment, (_itemId, offer) => cancel(offer));
      await sellUnpaid(payment, (itemId) => markSold(itemId));
    }
    // These two count: one was paid in the end, and nobody has tried the card of the other one yet.
    await sellUnpaid('declined', (_itemId, offer) => cancel(offer), true);
    expect(await sellAnd(({ offer }) => cancel(offer))).toBe('200');
    expect(await sellAnd(() => Promise.resolve())).toBe('409 accepting_paused');
  });

  it('may go on when it is long ago, or was not their doing', async () => {
    const buyerId = (await tools.addBidder()).person.id;
    const endAs = async (values: Partial<typeof sales.$inferInsert>) => {
      const itemId = await tools.addCopy(shop.sellerId, await api.addCard());
      const { offerId } = await api.addOnlineSale(itemId, {
        buyerId,
        state: 'cancelled',
        ...values,
      });
      const bidId = await api.addBid({ buyerId, status: 'accepted', endedAt: new Date() });
      await api.database.query('update app.offers set bid_id = $1 where id = $2', [bidId, offerId]);
    };
    for (let count = 0; count < limit; count += 1) {
      await endAs({ endedBecause: 'cancelled_by_seller', createdAt: longAgo });
      await endAs({ endedBecause: 'payment_failed' });
      await endAs({ endedBecause: 'cancelled_by_buyer' });
    }
    // An offer that did not come from a bid does not count either.
    for (let count = 0; count < limit; count += 1) {
      const itemId = await tools.addCopy(shop.sellerId, await api.addCard());
      await api.addOnlineSale(itemId, { state: 'cancelled', endedBecause: 'cancelled_by_seller' });
    }
    const cardId = await api.addCard();
    const tryIt = async () => {
      const itemId = await tools.addCopy(shop.sellerId, cardId);
      return (await sellTo(await tools.addBidder(), itemId, cardId)).code;
    };
    expect(await tryIt()).toBe('200');
    await endAs({ endedBecause: 'cancelled_by_seller' });
    await endAs({ state: 'refunded', endedBecause: 'not_shipped' });
    expect(await tryIt()).toBe('409 accepting_paused');
  });
});

describe('the full hour', () => {
  it('is when everyone sees a new bid, and when it goes', async () => {
    const [cardId, bidder] = [await api.addCard(), await tools.addBidder()];
    await tools.addCopy(shop.sellerId, cardId);
    const [empty, none] = [await pageOf(cardId), await listFor(shop.owner)];
    expect([empty, (JSON.parse(none) as SellerBids).total]).toEqual(['[]', 0]);
    const isStill = async (page: string, list: string) =>
      expect([await pageOf(cardId), await listFor(shop.owner)]).toEqual([page, list]);

    const { id } = await tools.addBid(bidder, cardId);
    await isStill(empty, none);
    await tools.passHour();
    const [page, list] = [await pageOf(cardId), await listFor(shop.owner)];
    expect([page.includes('"amountCents":10000'), (JSON.parse(list) as SellerBids).total]).toEqual([
      true,
      1,
    ]);
    // A change is seen neither as the end of the old one nor as the beginning of the new one.
    const change = { amountCents: 11_000, replacesBidId: id };
    const changed = await tools.addBid(bidder, cardId, change);
    await isStill(page, list);
    await tools.passHour();
    expect(await pageOf(cardId)).toBe(page.replace('10000', '11000'));
    const later = [await pageOf(cardId), await listFor(shop.owner)] as const;
    await tools.post(bidder.person, `/bids/${changed.id}/withdraw`);
    await isStill(...later);
    await tools.passHour();
    await isStill(empty, none);
  });

  it('shows nothing of a bid that is renewed: the same id, and the same bytes before and after it', async () => {
    const [cardId, bidder] = [await api.addCard(), await tools.addBidder()];
    await tools.addCopy(shop.sellerId, cardId);
    const bid = await tools.addBid(bidder, cardId);
    await tools.passHour();
    const [page, list] = [await pageOf(cardId), await listFor(shop.owner)];
    const renewed = await tools.place(bidder, cardId, { replacesBidId: bid.id });
    expect([renewed.statusCode, renewed.json<BidBody>().id]).toEqual([200, bid.id]);
    expect([await pageOf(cardId), await listFor(shop.owner)]).toEqual([page, list]);
    await tools.passHour();
    expect([await pageOf(cardId), await listFor(shop.owner)]).toEqual([page, list]);
  });

  it('is the same for the page and for the seller, whatever happens to 200 bids', async () => {
    const cards = await Promise.all(Array.from({ length: 12 }, () => api.addCard()));
    for (const cardId of cards) {
      await tools.addCopy(shop.sellerId, cardId, { visibility: 'private' });
    }
    const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)] as T;
    const bidders = await Promise.all(
      Array.from({ length: 40 }, async () => ({
        ...(await tools.addBidder()),
        isAnonymous: Math.random() < 0.6,
      })),
    );
    const compare = async () => {
      const onPages: string[] = [];
      let count = 0;
      const pages = await Promise.all(cards.map(bidsOn));
      for (const [index, groups] of pages.entries()) {
        for (const group of groups) {
          count += group.count;
          onPages.push(...group.highest.map((bid) => JSON.stringify([cards[index], bid])));
        }
      }
      const { bids: listed, total } = await tools.listFor(shop.owner, '?limit=100');
      const inList = listed.map((bid) => {
        const { cardId, amountCents, bidder } = bid as typeof bid & { cardId: string };
        return JSON.stringify([cardId, { amountCents, bidder }]);
      });
      expect([total, inList.length]).toEqual([count, count]);
      // The page has the five highest of each card.
      for (const bid of onPages) expect(inList).toContain(bid);
      return count;
    };
    const seen = new Set<number>();
    const open: { id: string; cardId: string; bidder: (typeof bidders)[number] }[] = [];
    for (let step = 0; step < 200; step += 1) {
      const chance = Math.random();
      if (chance < 0.5) {
        const [bidder, cardId] = [pick(bidders), pick(cards)];
        const amountCents = 100 * Math.ceil(Math.random() * 90);
        const { isAnonymous } = bidder;
        const placed = await tools.place(bidder, cardId, { amountCents, isAnonymous });
        if (placed.statusCode === 201) open.push({ id: placed.json<BidBody>().id, cardId, bidder });
      } else if (chance < 0.7 && open.length > 0) {
        const { id, bidder } = pick(open);
        await tools.post(bidder.person, `/bids/${id}/withdraw`);
      } else if (chance < 0.85 && open.length > 0) {
        const { id, cardId, bidder } = pick(open);
        const { isAnonymous } = bidder;
        const changed = await tools.place(bidder, cardId, { replacesBidId: id, isAnonymous });
        if (changed.statusCode === 201) {
          open.push({ id: changed.json<BidBody>().id, cardId, bidder });
        }
      } else if (chance < 0.88) await suspend(pick(bidders).person);
      else await tools.passHour();
      if (step % 8 === 0) seen.add(await compare());
    }
    expect(seen.size).toBeGreaterThan(3); // or nothing has happened
  });

  it('hides a suspension: anonymous bids stay until then, only a name goes at once', async () => {
    const [cardId, named, hidden] = [
      await api.addCard(),
      await tools.addBidder('works', { handle: 'has_a_name', displayName: 'Has A Name' }),
      await tools.addBidder(),
    ];
    const itemId = await tools.addCopy(shop.sellerId, cardId);
    const [withName, without] = [
      await tools.addBid(named, cardId, { isAnonymous: false, amountCents: 7_000 }),
      await tools.addBid(hidden, cardId, { amountCents: 6_000 }),
    ];
    await tools.passHour();
    const lists = async () => {
      const page = await bidsOn(cardId);
      const { bids: listed } = await tools.listFor(shop.owner);
      return [page[0]?.highest.map((bid) => bid.amountCents), listed.map((bid) => bid.amountCents)];
    };
    expect(await lists()).toEqual([
      [7_000, 6_000],
      [7_000, 6_000],
    ]);
    await suspend(hidden.person);
    expect(await lists()).toEqual([
      [7_000, 6_000],
      [7_000, 6_000],
    ]);
    await suspend(named.person);
    expect(await lists()).toEqual([[6_000], [6_000]]);
    expect(await pageOf(cardId)).not.toContain('has_a_name');
    for (const { id } of [withName, without]) {
      expect(codeOf(await tools.accept(shop.owner, id, itemId))).toBe('409 bidder_not_ready');
      expect(await rowOf(id)).toMatchObject({ status: 'expired', endedBecause: 'suspended' });
    }
    await tools.passHour();
    expect(await lists()).toEqual([undefined, []]);
    for (const { id } of [withName, without]) {
      expect(codeOf(await tools.accept(shop.owner, id, itemId))).toBe('409 bid_closed');
    }
    // They do not come back.
    const active = { status: 'active' };
    await api.call(admin, 'PATCH', `/v1/admin/users/${hidden.person.handle}`, active);
    expect(await lists()).toEqual([undefined, []]);
    expect((await rowOf(without.id))?.status).toBe('expired');
    // They hear why they were suspended, and nothing about each bid.
    expect(await tools.newsOf(hidden.person)).toMatchObject([{ kind: 'notice' }]);
  });
});
