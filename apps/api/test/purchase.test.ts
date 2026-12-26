import { randomUUID } from 'node:crypto';

import {
  addresses,
  auditLog,
  items,
  lockSale,
  moneyMoves,
  moveSale,
  offers,
  reservations,
  sales,
  sellerAccounts,
  users,
  withTransaction,
} from '@app/db';
import { photoKeys, type SaleChange } from '@app/domain';
import type { FakeCard } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { createSteps, giveCard, type Steps } from './purchase-scene.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let steps: Steps;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api);
});
afterAll(async () => {
  await steps.close();
  await api.close();
});
afterEach(() => {
  api.payments.isDown = false;
});

type Body = Record<string, unknown>;
type Response = Awaited<ReturnType<TestApi['call']>>;

const ADDRESS = { name: 'Find Me Name', line1: '4711 Secret Street', city: 'Hiddenville' };

/** A seller who can sell online, someone who works there, and a buyer with a card and an address. */
async function createScene(card: FakeCard = 'works', plan: 'free' | 'team' = 'free') {
  const [owner, staff, buyer, stranger] = [
    await api.addPerson({}, { verificationLevel: 2, displayName: 'The Shop' }),
    await api.addPerson({}, { displayName: 'Secret Staff' }),
    await api.addPerson({}, { displayName: 'The Buyer' }),
    await api.addPerson(),
  ];
  const sellerId = await api.addSeller(owner, { plan });
  await api.addStaff(sellerId, staff);
  const addressId = await api.addAddress(buyer.id, ADDRESS);
  const cardRef = await giveCard(api, buyer, card);
  const itemId = await addItem(sellerId);
  return { owner, staff, buyer, stranger, sellerId, itemId, addressId, cardRef };
}
type Scene = Awaited<ReturnType<typeof createScene>>;
const addItem = (sellerId: string, values?: Partial<typeof items.$inferInsert>) =>
  api.addItem(sellerId, { visibility: 'live', ships: true, priceCents: null, ...values });

const post = (who: Person, path: string, body?: Body) => api.call(who, 'POST', `/v1${path}`, body);
const get = (who: Person, path: string) => api.call(who, 'GET', `/v1${path}`);
const offerFor = ({ buyer, itemId, cardRef }: Scene, body?: Body) =>
  post(buyer, `/items/${itemId}/offers`, {
    channel: 'online',
    amountCents: 10_000,
    paymentMethodId: cardRef,
    ...body,
  });
const answer = (who: Person, offerId: string, how: string, body?: Body) =>
  post(who, `/offers/${offerId}/${how}`, body);

/** A good answer. Nothing about money may stay in a cache. */
function good<T>(response: Response): T {
  expect([response.statusCode < 300 || response.body, response.headers['cache-control']]).toEqual([
    true,
    'no-store',
  ]);
  return response.json<T>();
}
/** The status and the code of a refusal, and what is wrong with which field. */
function refusal(response: Response) {
  const { error } = response.json<{
    error?: { code: string; details?: { path: string; issue: string }[] };
  }>();
  const details = (error?.details ?? []).map(({ path, issue }) => `${path} ${issue}`);
  return [response.statusCode, error?.code, ...details].join(' ');
}

const readSale = async (saleId: string) => {
  const [sale] = await api.db.select().from(sales).where(eq(sales.id, saleId));
  if (sale === undefined) throw new Error('No sale');
  return sale;
};
const stateOf = async (saleId: string) => {
  const { state, paymentState, itemId } = await readSale(saleId);
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  return `${state}/${paymentState}, item ${item?.saleState} ${item?.visibility}`;
};
const move = (saleId: string, ...changes: SaleChange[]) =>
  withTransaction(steps.deps.pool, async (tx) => {
    for (const change of changes) {
      const locked = await lockSale(tx, saleId);
      if (locked === undefined) throw new Error('No sale');
      await moveSale(tx, steps.deps.jobs, { ...locked, change, actorId: null });
    }
  });
const paymentsOf = (saleId: string) =>
  api.payments.payments().filter((payment) => payment.saleId === saleId);
/** What the buyer has paid and not got back. */
const keptFrom = (saleId: string) =>
  paymentsOf(saleId).reduce((sum, one) => sum + one.paidCents - one.refundedCents, 0);

/** An offer that the owner has accepted. */
async function buy(scene: Scene, body?: Body) {
  const offer = good<OfferView>(await offerFor(scene, body));
  const { sale } = good<OfferView>(await answer(scene.owner, offer.id, 'accept'));
  if (sale === null) throw new Error('No sale');
  return { offerId: offer.id, saleId: sale.id };
}
/** The same, after the worker has charged the card. */
async function buyAndCharge(scene: Scene, body?: Body) {
  const bought = await buy(scene, body);
  await steps.step(bought.saleId);
  return bought;
}

describe('an online offer', () => {
  it('needs a saved card of the buyer', async () => {
    const scene = await createScene();
    const { stranger, buyer, itemId } = scene;
    const theirs = await giveCard(api, stranger);
    const id = (issue: string) => `400 invalid_request /paymentMethodId ${issue}`;
    expect(refusal(await offerFor(scene, { paymentMethodId: undefined }))).toBe(id('required'));
    expect(refusal(await offerFor(scene, { paymentMethodId: theirs }))).toBe(id('unknown'));
    expect(refusal(await offerFor(scene, { paymentMethodId: 'pm_none' }))).toBe(id('unknown'));
    const newcomer = { ...scene, buyer: await api.addPerson() };
    expect(refusal(await offerFor(newcomer))).toBe(id('unknown'));
    const atBooth = { channel: 'booth' };
    expect(refusal(await offerFor(scene, atBooth))).toBe(id('not_at_a_booth'));
    api.payments.isDown = true;
    expect(refusal(await offerFor(scene))).toBe('503 unavailable');
    api.payments.isDown = false;
    api.reportError.mockClear();
    expect(await api.db.$count(offers, eq(offers.itemId, itemId))).toBe(0);

    const made = await offerFor(scene);
    expect(good<OfferView>(made)).toMatchObject({ sale: null, youGetCents: null });
    expect(made.body).not.toContain('pm_');
    const [row] = await api.db.select().from(offers).where(eq(offers.buyerId, buyer.id));
    expect(row?.paymentMethodRef).toBe(scene.cardRef);
  });

  it('needs an address', async () => {
    const scene = await createScene();
    await api.db.update(addresses).set({ replacedAt: new Date() });
    expect(refusal(await offerFor(scene))).toBe('409 address_required');
  });

  it('is for what a card can pay, with the shipping', async () => {
    const scene = await createScene();
    const shipping = { shippingPaidBy: 'buyer', shippingCents: 10 };
    expect(refusal(await offerFor(scene, { amountCents: 49 }))).toBe('409 too_small');
    expect(refusal(await offerFor(scene, { amountCents: 39, ...shipping }))).toBe('409 too_small');
    expect(refusal(await offerFor(scene, { amountCents: 100_000_000 }))).toBe('409 too_large');
    const tooLarge = { amountCents: 99_999_990, ...shipping };
    expect(refusal(await offerFor(scene, tooLarge))).toBe('409 too_large');
    const { id } = good<OfferView>(await offerFor(scene, { amountCents: 40, ...shipping }));
    const counter = (amountCents: number) =>
      answer(scene.owner, id, 'counter', { amountCents, ...shipping });
    expect(refusal(await counter(39))).toBe('409 too_small');
    expect(refusal(await counter(99_999_990))).toBe('409 too_large');
    good(await counter(99_999_989));
  });

  it('that a phone sends again is still there when the card is gone', async () => {
    const scene = await createScene();
    const body = { clientId: randomUUID() };
    const first = good<OfferView>(await offerFor(scene, body));
    const { customerRef } = await api.payments.provider.createCustomer({ userId: scene.buyer.id });
    await api.payments.provider.removeCard({ customerRef, cardRef: scene.cardRef });
    const again = await offerFor(scene, body);
    expect([again.statusCode, again.json()]).toEqual([200, first]);
  });

  it('shows the owner what they would get, and nobody else', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, sellerId } = scene;
    const shipping = { shippingPaidBy: 'buyer', shippingCents: 500 };
    const { id } = good<OfferView>(await offerFor(scene, shipping));
    const seenBy = async (who: Person) =>
      good<OfferView>(await get(who, `/offers/${id}`)).youGetCents;
    expect([await seenBy(owner), await seenBy(staff), await seenBy(buyer)]).toEqual([
      10_100,
      null,
      null,
    ]);
    // An estimate follows the plan of the day.
    const isSeller = eq(sellerAccounts.id, sellerId);
    await api.db.update(sellerAccounts).set({ plan: 'seller' }).where(isSeller);
    expect(await seenBy(owner)).toBe(10_165);
    const atBooth = await api.addOffer(await addItem(sellerId), { amountCents: 700 });
    const { youGetCents } = good<OfferView>(await get(owner, `/offers/${atBooth}`));
    expect(youGetCents).toBe(700);
  });
});

describe('the card of an answer', () => {
  const field = (issue: string) => `400 invalid_request /paymentMethodId ${issue}`;
  const cardIn = async (offerId: string) =>
    (await api.db.select().from(offers).where(eq(offers.id, offerId)))[0]?.paymentMethodRef;

  it('is only named by the buyer, and else that of their last offer', async () => {
    const scene = await createScene();
    const { owner, buyer, stranger, cardRef } = scene;
    const first = good<OfferView>(await offerFor(scene));
    const named = { amountCents: 9_000, paymentMethodId: cardRef };
    expect(refusal(await answer(owner, first.id, 'counter', named))).toBe(
      field('not_for_the_seller'),
    );
    expect(refusal(await answer(owner, first.id, 'accept', { paymentMethodId: cardRef }))).toBe(
      field('not_for_the_seller'),
    );
    const terms = { amountCents: 9_000 };
    const second = good<OfferView>(await answer(owner, first.id, 'counter', terms));
    expect(await cardIn(second.id)).toBeNull();
    const third = good<OfferView>(await answer(buyer, second.id, 'counter', terms));
    expect(await cardIn(third.id)).toBe(cardRef);

    const fourth = good<OfferView>(await answer(owner, third.id, 'counter', terms));
    const theirs = { ...terms, paymentMethodId: await giveCard(api, stranger) };
    expect(refusal(await answer(buyer, fourth.id, 'counter', theirs))).toBe(field('unknown'));
    const { paymentMethodId } = theirs;
    expect(refusal(await answer(buyer, fourth.id, 'accept', { paymentMethodId }))).toBe(
      field('unknown'),
    );
    const other = await giveCard(api, buyer);
    const mine = { ...terms, paymentMethodId: other };
    const fifth = good<OfferView>(await answer(buyer, fourth.id, 'counter', mine));
    expect(await cardIn(fifth.id)).toBe(other);
  });

  it('is not needed at a booth, where nobody can name one', async () => {
    const { buyer, owner, sellerId, cardRef } = await createScene();
    const itemId = await addItem(sellerId);
    const mine = await api.addOffer(itemId, { buyerId: buyer.id, status: 'countered' });
    const theirs = { buyerId: buyer.id, madeBy: 'seller', parentOfferId: mine } as const;
    const offerId = await api.addOffer(itemId, { ...theirs, sellerUserId: owner.id });
    const named = { paymentMethodId: cardRef };
    expect(refusal(await answer(buyer, offerId, 'accept', named))).toBe(field('not_at_a_booth'));
    const { hold, sale } = good<OfferView>(await answer(buyer, offerId, 'accept'));
    expect([hold?.isActive, sale]).toEqual([true, null]);
  });

  it('is asked for again when the one of the last offer is gone', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, cardRef } = scene;
    const first = good<OfferView>(await offerFor(scene));
    const terms = { amountCents: 9_000 };
    const { id } = good<OfferView>(await answer(staff, first.id, 'counter', terms));
    const { customerRef } = await api.payments.provider.createCustomer({ userId: buyer.id });
    await api.payments.provider.removeCard({ customerRef, cardRef });
    expect(refusal(await answer(buyer, id, 'accept'))).toBe(field('required'));
    const other = await giveCard(api, buyer);
    const accepted = good<OfferView>(await answer(buyer, id, 'accept', { paymentMethodId: other }));
    const saleId = accepted.sale?.id ?? '';
    const [charge] = await api.db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
    expect(charge?.paymentMethodRef).toBe(other);
    // Whoever of the seller named the terms has sold it, and the buyer never learns who.
    expect((await readSale(saleId)).soldBy).toBe(staff.id);
    expect(accepted.handledBy).toBeNull();
    // The same again needs nothing, also when that card is gone too.
    await api.payments.provider.removeCard({ customerRef, cardRef: other });
    expect(good<OfferView>(await answer(buyer, id, 'accept')).sale?.id).toBe(saleId);
    expect(owner.id).not.toBe(staff.id);
  });
});

describe('accepting an online offer', () => {
  it('writes everything down at once, and asks nobody', async () => {
    const scene = await createScene();
    const { staff, buyer, sellerId, itemId, addressId, cardRef } = scene;
    const shipping = { shippingPaidBy: 'buyer', shippingCents: 500 };
    const { id: offerId } = good<OfferView>(await offerFor(scene, shipping));
    api.payments.isDown = true;
    const accepted = good<OfferView>(await answer(staff, offerId, 'accept'));
    api.payments.isDown = false;
    const saleId = accepted.sale?.id ?? '';
    expect(accepted).toMatchObject({
      status: 'accepted',
      hold: { isActive: true, expiresAt: null },
      sale: { state: 'reserved', paymentState: 'processing', problem: null },
      youGetCents: null,
    });
    const sale = await readSale(saleId);
    expect(sale).toMatchObject({
      itemId,
      sellerId,
      soldBy: staff.id,
      buyerId: buyer.id,
      offerId,
      channel: 'online',
      state: 'reserved',
      paymentState: 'processing',
      soldAt: null,
      priceCents: 10_000,
      ...shipping,
      processingCents: 335,
      appFeeCents: 65,
      chargedCents: 10_500,
      sellerCents: 10_100,
      shipToId: addressId,
    });
    expect((sale.dueAt?.getTime() ?? 0) - sale.createdAt.getTime()).toBe(DAY);
    expect(accepted.sale?.payBy).toBe(sale.dueAt?.toISOString());
    expect(
      await api.db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId)),
    ).toMatchObject([
      { kind: 'charge', status: 'waiting', amountCents: 10_500, paymentMethodRef: cardRef },
    ]);
    const jobs = await api.database.query(
      `select data from pgboss.job where name = 'payments.step' and data ->> 'saleId' = $1`,
      [saleId],
    );
    expect(jobs).toEqual([{ data: { saleId } }]);
    const [created, ...more] = await api.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, saleId));
    expect([created?.action, created?.actorId, more]).toEqual(['sale.created', staff.id, []]);
    expect(paymentsOf(saleId)).toEqual([]);
  });

  it.each([
    // price, shipping of the buyer, taken from a free seller, taken from one who pays for a plan
    [500, 0, 45, 45],
    [1_000, 0, 59, 59],
    [1_500, 0, 74, 74], // half a cent goes up
    [4_000, 500, 161, 161],
    [10_000, 0, 400, 320],
    [50_000, 0, 2_000, 1_480],
    [500_000, 0, 20_000, 14_530],
  ])('takes the fees of %i cents and %i for shipping', async (price, shipping, free, paid) => {
    for (const [plan, taken] of [
      ['free', free],
      ['team', paid],
    ] as const) {
      const scene = await createScene('works', plan);
      const terms = shipping === 0 ? {} : { shippingPaidBy: 'buyer', shippingCents: shipping };
      const { saleId, offerId } = await buy(scene, { amountCents: price, ...terms });
      const { processingCents, appFeeCents, sellerCents } = await readSale(saleId);
      expect([processingCents + appFeeCents, sellerCents]).toEqual([
        taken,
        price + shipping - taken,
      ]);
      const seen = good<OfferView>(await get(scene.owner, `/offers/${offerId}`));
      expect(seen.youGetCents).toBe(sellerCents);
    }
  });

  it('keeps its fees when the plan of the seller changes', async () => {
    const scene = await createScene();
    const { owner, sellerId } = scene;
    const { saleId, offerId } = await buy(scene);
    const isSeller = eq(sellerAccounts.id, sellerId);
    await api.db.update(sellerAccounts).set({ plan: 'corporate' }).where(isSeller);
    await steps.step(saleId);
    expect(await readSale(saleId)).toMatchObject({ processingCents: 320, appFeeCents: 80 });
    expect(good<OfferView>(await get(owner, `/offers/${offerId}`)).youGetCents).toBe(9_600);
  });

  it('is refused when a card cannot pay it, also when the limits were others before', async () => {
    const { owner, buyer, sellerId, cardRef } = await createScene();
    const mine = { buyerId: buyer.id, channel: 'online', shippingPaidBy: 'seller' } as const;
    for (const [amountCents, code] of [
      [49, '409 too_small'],
      [100_000_000, '409 too_large'],
    ] as const) {
      const values = { ...mine, amountCents, paymentMethodRef: cardRef };
      const offerId = await api.addOffer(await addItem(sellerId), values);
      expect(refusal(await answer(owner, offerId, 'accept'))).toBe(code);
    }
  });

  it('is refused when there is no address, and only the buyer learns that', async () => {
    const scene = await createScene();
    const { owner, buyer, stranger } = scene;
    const mine = good<OfferView>(await offerFor(scene));
    const second = { ...scene, buyer: stranger, cardRef: await giveCard(api, stranger) };
    const theirs = good<OfferView>(await offerFor(second));
    const terms = { amountCents: 9_000 };
    const counter = good<OfferView>(await answer(owner, theirs.id, 'counter', terms));
    await api.db.update(addresses).set({ replacedAt: new Date() });
    expect(refusal(await answer(owner, mine.id, 'accept'))).toBe('409 buyer_not_ready');
    expect(refusal(await answer(stranger, counter.id, 'accept'))).toBe('409 address_required');
    expect(await api.db.$count(sales, eq(sales.itemId, scene.itemId))).toBe(0);
    await api.addAddress(buyer.id);
    good(await answer(owner, mine.id, 'accept'));
  });
});

describe('paying', () => {
  const pay = async (who: Person, saleId: string) => post(who, `/sales/${saleId}/pay`);
  interface Paid {
    sale: { state: string; paymentState: string; paymentProblem: string | null; dueAt: string };
    clientSecret: string | null;
  }

  it.each([
    ['declined', 'declined'],
    ['needsBuyer', 'confirm'],
  ] as const)('again, when the payment has failed: %s', async (card, paymentProblem) => {
    const scene = await createScene(card);
    const { owner, staff, buyer } = scene;
    const { saleId, offerId } = await buy(scene);
    // The worker has not begun.
    expect(good<Paid>(await pay(buyer, saleId))).toMatchObject({
      sale: { paymentState: 'processing', actions: ['cancel', 'add_photo'] },
      clientSecret: null,
    });
    await steps.step(saleId);
    const failed = good<Paid>(await pay(buyer, saleId));
    const [payment] = paymentsOf(saleId);
    expect(failed).toMatchObject({
      sale: {
        state: 'reserved',
        paymentState: 'failed',
        paymentProblem,
        actions: ['pay', 'cancel', 'add_photo'],
      },
      clientSecret: `${payment?.ref}_secret`,
    });
    const seen = good<OfferView>(await get(buyer, `/offers/${offerId}`));
    expect(seen.sale).toEqual({
      id: saleId,
      state: 'reserved',
      paymentState: 'failed',
      payBy: failed.sale.dueAt,
      problem: paymentProblem,
    });
    for (const who of [owner, staff]) {
      const theirs = good<OfferView>(await get(who, `/offers/${offerId}`));
      expect(theirs.sale).toEqual({ ...seen.sale, problem: null });
    }

    // Another card that is refused: the same payment, and no new time.
    await api.payments.finishAsBuyer(payment?.ref ?? '', 'declined');
    const again = good<Paid>(await pay(buyer, saleId));
    expect(again).toMatchObject({
      sale: { dueAt: failed.sale.dueAt, paymentProblem: 'declined' },
      clientSecret: failed.clientSecret,
    });
    await api.payments.finishAsBuyer(payment?.ref ?? '');
    for (let count = 0; count < 2; count += 1) {
      const paid = good<Paid>(await pay(buyer, saleId));
      expect(paid).toMatchObject({
        sale: {
          state: 'sold',
          paymentState: 'paid',
          paymentProblem: null,
          actions: ['add_photo'],
        },
        clientSecret: null,
      });
    }
    expect(paymentsOf(saleId)).toHaveLength(1);
    expect(keptFrom(saleId)).toBe(10_000);
    const over = good<OfferView>(await get(buyer, `/offers/${offerId}`)).sale;
    expect(over).toMatchObject({ state: 'sold', payBy: null, problem: null });
  });

  it('works when the saved card was gone before it was charged', async () => {
    const scene = await createScene();
    const { saleId } = await buy(scene);
    const { customerRef } = await api.payments.provider.createCustomer({ userId: scene.buyer.id });
    await api.payments.provider.removeCard({ customerRef, cardRef: scene.cardRef });
    await steps.step(saleId);
    const failed = good<Paid>(await pay(scene.buyer, saleId));
    expect(failed.sale.paymentProblem).toBe('declined');
    expect(failed.clientSecret).toEqual(expect.any(String));
  });

  it('is only for the buyer, and does not say to others that there is a sale', async () => {
    const scene = await createScene('declined');
    const { owner, staff, stranger } = scene;
    const { saleId } = await buyAndCharge(scene);
    const admin = await api.addPerson({}, { isAdmin: true });
    const unknown = refusal(await pay(stranger, randomUUID()));
    expect(unknown).toBe('404 not_found');
    for (const who of [owner, staff, stranger, admin]) {
      expect(refusal(await pay(who, saleId))).toBe(unknown);
    }
  });

  it('needs no level, so that someone with a new email address can still do it', async () => {
    const scene = await createScene('declined');
    const { saleId } = await buyAndCharge(scene);
    const isBuyer = eq(users.id, scene.buyer.id);
    await api.db.update(users).set({ verificationLevel: 0 }).where(isBuyer);
    good(await pay(scene.buyer, saleId));
    const ended = good<Body>(await post(scene.buyer, `/sales/${saleId}/cancel`));
    expect(ended).toMatchObject({ state: 'cancelled' });
  });

  it('is over when the time is up or someone has cancelled', async () => {
    const [late, cancelled] = [await createScene('declined'), await createScene('declined')];
    const first = await buyAndCharge(late);
    await api.db
      .update(sales)
      .set({ dueAt: new Date(0) })
      .where(eq(sales.id, first.saleId));
    await steps.step(first.saleId);
    expect(await stateOf(first.saleId)).toBe('cancelled/cancelled, item available live');
    expect(refusal(await pay(late.buyer, first.saleId))).toBe('409 sale_over');
    const second = await buyAndCharge(cancelled);
    good(await post(cancelled.owner, `/sales/${second.saleId}/cancel`));
    expect(refusal(await pay(cancelled.buyer, second.saleId))).toBe('409 sale_over');
  });

  it('answers 503 while the provider is away, and changes nothing', async () => {
    const scene = await createScene('declined');
    const { saleId } = await buyAndCharge(scene);
    const before = await readSale(saleId);
    api.payments.isDown = true;
    expect(refusal(await pay(scene.buyer, saleId))).toBe('503 unavailable');
    api.reportError.mockClear();
    expect(await readSale(saleId)).toEqual(before);
  });
});

describe('cancelling', () => {
  const cancel = (who: Person, saleId: string) => post(who, `/sales/${saleId}/cancel`);

  it.each(['buyer', 'staff'] as const)(
    'before the payment is possible for the %s',
    async (role) => {
      const scene = await createScene();
      const { saleId } = await buy(scene);
      const change = role === 'buyer' ? 'cancelled_by_buyer' : 'cancelled_by_seller';
      const ended = good<Body>(await cancel(scene[role], saleId));
      expect(ended).toMatchObject({ id: saleId, state: 'cancelled', endedBecause: change });
      expect(await stateOf(saleId)).toBe('cancelled/cancelling, item available live');
      const history = await api.db.$count(auditLog, eq(auditLog.entityId, saleId));
      expect(good(await cancel(scene[role], saleId))).toEqual(ended);
      expect(await api.db.$count(auditLog, eq(auditLog.entityId, saleId))).toBe(history);
      const other = role === 'buyer' ? scene.owner : scene.buyer;
      expect(refusal(await cancel(other, saleId))).toBe('409 sale_over');
      expect(refusal(await cancel(scene.stranger, saleId))).toBe('404 not_found');
      await steps.step(saleId);
      expect([await stateOf(saleId), keptFrom(saleId)]).toEqual([
        'cancelled/cancelled, item available live',
        0,
      ]);
      // The item is for sale again.
      good(await offerFor({ ...scene, buyer: scene.buyer }));
    },
  );

  it('after the payment is only possible for the seller, until the card is sent', async () => {
    const scene = await createScene();
    const { owner, buyer } = scene;
    const { saleId } = await buyAndCharge(scene);
    expect(refusal(await cancel(buyer, saleId))).toBe('409 too_late');
    good(await cancel(owner, saleId));
    await steps.step(saleId);
    // It comes back private: the seller decides again whether it is for sale.
    expect(await stateOf(saleId)).toBe('refunded/refunded, item available private');
    expect(keptFrom(saleId)).toBe(0);

    const sent = await createScene();
    const second = await buyAndCharge(sent);
    await move(second.saleId, 'shipped');
    for (const who of [sent.owner, sent.buyer]) {
      expect(refusal(await cancel(who, second.saleId))).toBe('409 too_late');
    }
    await move(second.saleId, 'delivered', 'inspection_over');
    expect(refusal(await cancel(sent.owner, second.saleId))).toBe('409 sale_over');
  });

  it('through the hold does the same', async () => {
    const scene = await createScene();
    const { buyer, owner } = scene;
    const { saleId, offerId } = await buy(scene);
    const [hold] = await api.db
      .select()
      .from(reservations)
      .where(eq(reservations.offerId, offerId));
    const cancelHold = (who: Person) => post(who, `/reservations/${hold?.id}/cancel`);
    for (let count = 0; count < 2; count += 1) {
      expect(good<OfferView>(await cancelHold(buyer))).toMatchObject({
        id: offerId,
        hold: { isActive: false, endedBecause: 'cancelled_by_buyer' },
        sale: { id: saleId, state: 'cancelled', payBy: null },
      });
    }
    expect(refusal(await cancelHold(owner))).toBe('409 sale_over');
    await steps.step(saleId);
    expect(await stateOf(saleId)).toBe('cancelled/cancelled, item available live');

    const paid = await createScene();
    const second = await buyAndCharge(paid);
    const isTheirs = eq(reservations.offerId, second.offerId);
    const [over] = await api.db.select().from(reservations).where(isTheirs);
    const late = await post(paid.buyer, `/reservations/${over?.id}/cancel`);
    expect(refusal(late)).toBe('409 too_late');
  });
});

describe('a booth sale of an item that someone has bought online', () => {
  const sell = (who: Person, itemId: string, body?: Body) =>
    post(who, `/items/${itemId}/mark-sold`, {
      clientId: randomUUID(),
      priceCents: 900,
      showId: null,
      ...body,
    });
  interface Sold {
    id: string;
    other: { handle: string } | null;
    heldFor: { handle: string } | null;
  }

  it('stands while nobody has paid, and the payment is stopped', async () => {
    const scene = await createScene('declined');
    const { owner, buyer, itemId } = scene;
    const { saleId, offerId } = await buyAndCharge(scene);
    const sold = good<Sold>(await sell(owner, itemId));
    expect(sold).toMatchObject({ other: null, heldFor: { handle: buyer.handle } });
    await steps.step(saleId);
    expect(await stateOf(saleId)).toBe('cancelled/cancelled, item completed live');
    expect(paymentsOf(saleId)).toMatchObject([{ status: 'cancelled' }]);
    const seen = good<OfferView>(await get(buyer, `/offers/${offerId}`));
    expect(seen).toMatchObject({
      hold: { endedBecause: 'sold_to_other' },
      sale: { id: saleId, state: 'cancelled' },
      itemId: null,
    });
  });

  it('is asked about first when it is paid, and then the online buyer gets everything back', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, itemId } = scene;
    const { saleId } = await buyAndCharge(scene);
    const body = { clientId: randomUUID() };
    const asked = `409 sold_online /saleId ${saleId}`;
    expect(refusal(await sell(staff, itemId, body))).toBe(asked);
    expect(refusal(await sell(staff, itemId, { ...body, cancelsOnlineSale: false }))).toBe(asked);
    expect(await stateOf(saleId)).toBe('sold/paid, item sold live');

    const sure = { ...body, cancelsOnlineSale: true };
    const response = await sell(staff, itemId, sure);
    expect(response.statusCode).toBe(201);
    const sold = good<Sold>(response);
    expect(sold.heldFor).toMatchObject({ handle: buyer.handle });
    await steps.step(saleId);
    expect(await stateOf(saleId)).toBe('refunded/refunded, item completed live');
    expect([keptFrom(saleId), (await readSale(saleId)).endedBecause]).toEqual([0, 'sold_at_booth']);
    for (const again of [body, sure]) {
      const late = await sell(staff, itemId, again);
      expect([late.statusCode, late.json()]).toEqual([200, sold]);
    }
    expect(refusal(await sell(owner, itemId))).toBe(`409 already_sold /saleId ${sold.id}`);
    expect(await api.db.$count(sales, eq(sales.itemId, itemId))).toBe(2);
  });

  it('can be to the online buyer, who pays at the table after all', async () => {
    for (const isPaid of [false, true]) {
      const scene = await createScene();
      const { owner, buyer, itemId } = scene;
      const { saleId, offerId } = isPaid ? await buyAndCharge(scene) : await buy(scene);
      const body = { offerId, cancelsOnlineSale: isPaid };
      const sold = good<Sold>(await sell(owner, itemId, body));
      expect(sold).toMatchObject({ other: { handle: buyer.handle }, heldFor: null });
      await steps.step(saleId);
      expect(keptFrom(saleId)).toBe(0);
      const seen = good<OfferView>(await get(buyer, `/offers/${offerId}`));
      expect(seen).toMatchObject({
        itemId,
        hold: { endedBecause: 'sold' },
        sale: { id: sold.id, state: 'completed', paymentState: 'none' },
      });
    }
  });

  it('does not take an online offer whose sale is over already', async () => {
    const scene = await createScene();
    const { owner, itemId } = scene;
    const { saleId, offerId } = await buy(scene);
    good(await post(owner, `/sales/${saleId}/cancel`));
    expect(refusal(await sell(owner, itemId, { offerId }))).toBe('409 no_such_offer');
    good(await sell(owner, itemId));
  });

  it('is not possible once the card is sent', async () => {
    const scene = await createScene();
    const { saleId } = await buyAndCharge(scene);
    for (const change of ['shipped', 'delivered', 'inspection_over'] as const) {
      await move(saleId, change);
      const late = await sell(scene.owner, scene.itemId, { cancelsOnlineSale: true });
      expect(refusal(late)).toBe(`409 already_sold /saleId ${saleId}`);
    }
  });
});

describe('the lists', () => {
  interface Deals {
    deals: OfferView[];
    paymentProblems: number;
  }
  interface Listed {
    id: string;
    item: { title: string; photo: string | null };
    fees: unknown;
    dueAt: string | null;
  }
  const dealsOf = async (who: Person, tab: string) =>
    good<Deals>(await get(who, `/deals?tab=${tab}`));
  const salesOf = async (who: Person, as: string) =>
    good<{ sales: Listed[] }>(await get(who, `/sales?as=${as}`)).sales;

  it('show a purchase as pending until it is paid, and count what needs the buyer', async () => {
    const scene = await createScene('declined');
    const { buyer, owner } = scene;
    const { saleId, offerId } = await buy(scene);
    const pending = async (who: Person) => {
      const { deals, paymentProblems } = await dealsOf(who, 'pending');
      return { sales: deals.map(({ id, sale }) => [id, sale?.paymentState]), paymentProblems };
    };
    const waits = (state: string, paymentProblems: number) => ({
      sales: [[offerId, state]],
      paymentProblems,
    });
    expect(await pending(buyer)).toEqual(waits('processing', 0));
    await steps.step(saleId);
    expect(await pending(buyer)).toEqual(waits('failed', 1));
    expect(await pending(owner)).toEqual(waits('failed', 0));
    expect((await dealsOf(buyer, 'closed')).paymentProblems).toBe(1);
    expect([await salesOf(buyer, 'buyer'), await salesOf(owner, 'seller')]).toEqual([[], []]);

    await api.payments.finishAsBuyer(paymentsOf(saleId)[0]?.ref ?? '');
    await steps.step(saleId);
    expect(await pending(buyer)).toEqual({ sales: [], paymentProblems: 0 });
    expect((await dealsOf(buyer, 'closed')).deals.map(({ id }) => id)).toEqual([offerId]);
    expect((await salesOf(buyer, 'buyer')).map(({ id }) => id)).toEqual([saleId]);
  });

  it('show both sides a sale with its state, and only the owner its fees', async () => {
    const scene = await createScene();
    const { buyer, owner, staff } = scene;
    const shipping = { shippingPaidBy: 'buyer', shippingCents: 500 };
    const { saleId } = await buyAndCharge(scene, shipping);
    const both = {
      id: saleId,
      channel: 'online',
      state: 'sold',
      paymentState: 'paid',
      dueAt: (await readSale(saleId)).dueAt?.toISOString(),
      endedBecause: null,
      priceCents: 10_000,
      ...shipping,
      chargedCents: 10_500,
    };
    const fees = { processingCents: 335, appFeeCents: 65, sellerCents: 10_100 };
    expect(await salesOf(buyer, 'buyer')).toMatchObject([{ ...both, you: 'buyer', fees: null }]);
    expect(await salesOf(staff, 'seller')).toMatchObject([{ ...both, you: 'seller', fees: null }]);
    expect(await salesOf(owner, 'seller')).toMatchObject([{ ...both, you: 'seller', fees }]);
  });

  it('keep a sale whose money went back, but not a photo of what the item is now', async () => {
    const scene = await createScene();
    const { buyer, owner, itemId } = scene;
    const keys = photoKeys(await api.addPhoto(itemId), 1);
    const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
    for (const key of [keys.large, keys.thumbnail]) api.storage.files.set(key, file);
    const { saleId } = await buyAndCharge(scene);
    const [bought] = await salesOf(buyer, 'buyer');
    expect(bought?.item.photo).toEqual(expect.any(String));
    good(await post(owner, `/sales/${saleId}/cancel`));
    const cardId = await api.addCard({ player: 'Quentin Findme' });
    await api.db.update(items).set({ cardId }).where(eq(items.id, itemId));
    const [ended] = await salesOf(buyer, 'buyer');
    expect(ended).toMatchObject({
      id: saleId,
      state: 'refunded',
      endedBecause: 'cancelled_by_seller',
      dueAt: null,
      item: { title: bought?.item.title, photo: null },
    });
    expect((await salesOf(owner, 'seller'))[0]?.item.photo).toEqual(expect.any(String));
  });

  it('need no level', async () => {
    const person = await api.addPerson({ phone: null, phoneConfirmed: false });
    expect(await salesOf(person, 'buyer')).toEqual([]);
  });
});

it('never tells the buyer whether the seller can be paid', async () => {
  const scene = await createScene();
  const { sellerId, owner, buyer } = scene;
  const { saleId, offerId } = await buyAndCharge(scene);
  await move(saleId, 'shipped', 'delivered', 'inspection_over');
  const account = { email: 'seller@example.com', handle: owner.handle };
  const { accountRef } = await steps.deps.payments.createSellerAccount({ sellerId, ...account });
  api.payments.changeSeller(accountRef, { enabled: true, need: null });

  for (const payoutsEnabled of [false, true]) {
    await api.db
      .update(sellerAccounts)
      .set({ providerAccountId: accountRef, payoutsEnabled })
      .where(eq(sellerAccounts.id, sellerId));
    await steps.step(saleId);
    const paymentState = payoutsEnabled ? 'paid_out' : 'payout_pending';
    for (const [who, as, expected] of [
      [owner, 'seller', paymentState],
      [buyer, 'buyer', 'paid'],
    ] as const) {
      const answers = [
        await get(who, `/sales/${saleId}`),
        await get(who, `/sales?as=${as}`),
        await get(who, `/offers/${offerId}`),
        await get(who, '/deals?tab=closed'),
        ...(who === buyer ? [await post(buyer, `/sales/${saleId}/pay`)] : []),
      ];
      for (const answered of answers) {
        good(answered);
        const states = answered.body.matchAll(/"paymentState":"(\w+)"/g);
        expect(new Set([...states].map(([, state]) => state))).toEqual(new Set([expected]));
      }
    }
  }
});

it('tells each side only what is theirs, whatever happens to the payment', async () => {
  const seen: Record<'owner' | 'staff' | 'buyer', string[]> = { owner: [], staff: [], buyer: [] };
  /** In which states a sale shows the address of the buyer, and whether it is all of it. */
  const addressIn = {
    owner: new Set<string>(),
    staff: new Set<string>(),
    buyer: new Set<string>(),
  };
  const note = (role: keyof typeof seen, body: string) => {
    const hidden = body.replace(/"shipTo":(\{[^}]*\})/, (_all, shipTo: string) => {
      const isAll = Object.values(ADDRESS).every((part) => shipTo.includes(part));
      addressIn[role].add(`${/"state":"(\w+)"/.exec(body)?.[1]} ${isAll ? 'all' : 'a part'}`);
      return '';
    });
    seen[role].push(hidden);
  };
  for (const card of ['works', 'declined', 'needsBuyer'] as const) {
    const scene = await createScene(card);
    const { owner, buyer, itemId } = scene;
    const readAll = async (saleId: string, offerId: string) => {
      for (const role of ['owner', 'staff', 'buyer'] as const) {
        const as = role === 'buyer' ? 'buyer' : 'seller';
        for (const path of [
          `/offers/${offerId}`,
          `/sales/${saleId}`,
          `/sales?as=${as}`,
          '/deals?tab=pending',
          '/deals?tab=closed',
        ]) {
          const response = await get(scene[role], path);
          good(response);
          note(role, response.body);
        }
      }
    };
    const { saleId, offerId } = await buy(scene);
    await readAll(saleId, offerId);
    await steps.step(saleId);
    await readAll(saleId, offerId);
    note('buyer', (await post(buyer, `/sales/${saleId}/pay`)).body);
    seen.owner.push((await post(owner, `/sales/${saleId}/cancel`)).body);
    await steps.step(saleId);
    await readAll(saleId, offerId);
    seen.owner.push(
      (
        await post(owner, `/items/${itemId}/mark-sold`, {
          clientId: randomUUID(),
          priceCents: 1,
          showId: null,
        })
      ).body,
    );
  }
  for (const body of [...seen.owner, ...seen.staff]) {
    expect(body).not.toMatch(/declined|"confirm"|_secret/);
  }
  for (const body of [...seen.staff, ...seen.buyer]) {
    expect(body).not.toMatch(/processingCents|appFeeCents|sellerCents|:9600|"youGetCents":\d/);
  }
  // Whoever has to send the card needs it, and only from the payment on.
  expect([...addressIn.owner]).toEqual(['sold all']);
  expect([...addressIn.staff]).toEqual(['sold all']);
  expect(seen.buyer.join()).toMatch(/declined/);
  expect(seen.buyer.join()).toMatch(/_secret/);
  for (const body of Object.values(seen).flat()) {
    for (const secret of [...Object.values(ADDRESS), '"75201"', 'pm_', 'cus_', '"4242"']) {
      expect(body).not.toContain(secret);
    }
  }
});

it('leaves no address, card or secret in a job, the history or a report', async () => {
  const secrets = [...Object.values(ADDRESS), 'pm\\_', 'cus\\_', '\\_secret'];
  for (const query of [
    `select action from app.audit_log where (coalesce(before::text, '') || after::text) like any ($1)`,
    `select name from pgboss.job where data::text like any ($1)`,
  ]) {
    expect(await api.database.query(query, [secrets.map((one) => `%${one}%`)])).toEqual([]);
  }
  expect(api.reportError).not.toHaveBeenCalled();
});
