import { randomUUID } from 'node:crypto';

import {
  addresses,
  cards,
  chargebacks,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  disputes,
  items,
  type JobSender,
  moneyMoves,
  offers,
  sales,
  sellerAccounts,
  users,
} from '@app/db';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import type { DealState, PaymentState } from '@app/domain';
import { createFakePayments } from '@app/providers/testing';
import { and, eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { copyChargeback, type PaymentDependencies } from '../src/index.ts';

const fake = createFakePayments();
const reportError = vi.fn<PaymentDependencies['reportError']>();
let database: TestDatabase;
let pool: Pool;
let db: Database;
let jobs: JobSender;
let customerRef: string;
const [buyerId, ownerId, sellerId, cardId] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];

beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
  db = createDatabase(pool);
  jobs = createJobSender(database.config, () => {});
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await db.insert(users).values([
    { id: buyerId, handle: 'buyer', displayName: 'Buyer', ...age },
    { id: ownerId, handle: 'owner', displayName: 'Owner', ...age },
  ]);
  await db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: ownerId });
  await db.insert(cards).values({
    id: cardId,
    identityKey: 'test',
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    insertName: '',
    cardNumber: '1',
    variation: '',
    parallel: '',
    player: 'Tiger Woods',
    searchWords: ['tiger'],
    extraWords: 0,
    source: 'test',
  });
  ({ customerRef } = await fake.provider.createCustomer({ userId: buyerId }));
});
beforeEach(() => reportError.mockClear());
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await database.drop();
});

const PRICE = 10_000;
/** A sale whose money is at the provider. */
async function addSale(
  state: Exclude<DealState, 'cancelled'> = 'shipped',
  paymentState: PaymentState = 'paid',
) {
  const [itemId, offerId, saleId, shipToId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const isOver = ['completed', 'refunded'].includes(state);
  await db
    .insert(items)
    .values({ id: itemId, sellerId, cardId, visibility: 'live', saleState: state });
  const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
  await db
    .insert(addresses)
    .values({ id: shipToId, userId: buyerId, name: 'Someone', ...place, replacedAt: new Date() });
  const both = { itemId, sellerId, buyerId, channel: 'online' } as const;
  await db.insert(offers).values({
    ...both,
    id: offerId,
    madeBy: 'buyer',
    itemTitle: 'A card',
    amountCents: PRICE,
    shippingPaidBy: 'seller',
    paymentMethodRef: 'pm_1',
    status: 'accepted',
    expiresAt: new Date(),
  });
  await db.insert(sales).values({
    ...both,
    id: saleId,
    soldBy: ownerId,
    offerId,
    state,
    paymentState,
    dueAt: isOver ? null : new Date(Date.now() + 60_000),
    soldAt: new Date(),
    completedAt: state === 'completed' ? new Date() : null,
    endedBecause: state === 'refunded' ? 'cancelled_by_seller' : null,
    priceCents: PRICE,
    shippingPaidBy: 'seller',
    processingCents: 320,
    appFeeCents: 80,
    shipToId,
  });
  const { provider, testCards } = fake;
  const { paymentRef } = await provider.createPayment({
    key: `${saleId}:create`,
    saleId,
    customerRef,
    amountCents: PRICE,
  });
  await provider.confirmPayment({
    key: `${saleId}:confirm`,
    paymentRef,
    cardRef: testCards.works,
  });
  const charge = { kind: 'charge', amountCents: PRICE, paymentMethodRef: 'pm_1' } as const;
  await db
    .insert(moneyMoves)
    .values({ saleId, ...charge, status: 'done', providerRef: paymentRef });
  return { saleId, itemId, paymentRef };
}

const copy = (ref: string) =>
  copyChargeback({ pool, payments: fake.provider, jobs, reportError }, ref);
const saleOf = async (saleId: string) => {
  const [sale] = await db.select().from(sales).where(eq(sales.id, saleId));
  return sale && `${sale.state}/${sale.paymentState}`;
};
const caseOf = async (ref: string) =>
  (await db.select().from(chargebacks).where(eq(chargebacks.providerRef, ref)))[0];
const moneyOf = async (saleId: string) => {
  const rows = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
  return Object.fromEntries(rows.map(({ kind, status }) => [kind, status]));
};
const jobsOf = async (saleId: string) =>
  (
    await database.query(
      `select 1 from pgboss.job where name = 'payments.step' and data ->> 'saleId' = $1`,
      [saleId],
    )
  ).length;
const alarms = () =>
  reportError.mock.calls.map(
    ([error]) => (error instanceof Error && Reflect.get(error, 'code')) as unknown,
  );

describe('a case at the bank', () => {
  it('that is open is saved, and changes nothing of the deal', async () => {
    const { saleId, paymentRef } = await addSale();
    const ref = fake.openChargeback(paymentRef);
    for (let time = 0; time < 3; time += 1) await copy(ref);
    expect(await caseOf(ref)).toMatchObject({
      saleId,
      status: 'open',
      isRefundable: false,
      amountCents: PRICE,
      reason: 'fraudulent',
    });
    expect((await caseOf(ref))?.respondBy).not.toBeNull();
    expect([await saleOf(saleId), await jobsOf(saleId), alarms()]).toEqual(['shipped/paid', 0, []]);
  });

  it('lets the payout go on once it is won', async () => {
    const { saleId, paymentRef } = await addSale('completed', 'payout_pending');
    const ref = fake.openChargeback(paymentRef);
    await copy(ref);
    fake.changeChargeback(ref, { status: 'won' });
    for (let time = 0; time < 3; time += 1) await copy(ref);
    expect((await caseOf(ref))?.status).toBe('won');
    expect([await saleOf(saleId), await jobsOf(saleId)]).toEqual(['completed/payout_pending', 1]);
  });

  it.each([
    ['sold', 'available'],
    ['shipped', 'refunded'],
    ['delivered', 'refunded'],
  ] as const)('takes the money back when it is lost: %s', async (state, itemState) => {
    const { saleId, itemId, paymentRef } = await addSale(state);
    const ref = fake.openChargeback(paymentRef, { status: 'lost' });
    for (let time = 0; time < 3; time += 1) await copy(ref);
    expect([await saleOf(saleId), (await caseOf(ref))?.status]).toEqual([
      'refunded/refunded',
      'lost',
    ]);
    const [item] = await db.select().from(items).where(eq(items.id, itemId));
    expect(item?.saleState).toBe(itemState);
    // The bank gives the buyer the money, so we must not.
    expect([await moneyOf(saleId), alarms()]).toEqual([{ charge: 'done' }, []]);
  });

  it('takes it back from the seller too when it is lost after the payout', async () => {
    const { saleId, paymentRef } = await addSale('completed', 'paid_out');
    await db.insert(moneyMoves).values({
      saleId,
      kind: 'transfer',
      amountCents: 9_600,
      status: 'done',
      providerRef: `tr_${saleId}`,
    });
    const ref = fake.openChargeback(paymentRef);
    await copy(ref);
    expect(await saleOf(saleId)).toBe('completed/paid_out');
    fake.changeChargeback(ref, { status: 'lost' });
    await copy(ref);
    await copy(ref);
    expect(await saleOf(saleId)).toBe('refunded/refunded');
    expect(await moneyOf(saleId)).toEqual({
      charge: 'done',
      transfer: 'done',
      reversal: 'waiting',
    });
  });

  it('ends an open dispute, and stops a refund of ours that was not sent', async () => {
    const disputed = await addSale('disputed');
    await db
      .insert(disputes)
      .values({ saleId: disputed.saleId, reason: 'fake', note: 'x', status: 'admin' });
    await copy(fake.openChargeback(disputed.paymentRef, { status: 'lost' }));
    const [dispute] = await db.select().from(disputes).where(eq(disputes.saleId, disputed.saleId));
    expect(dispute).toMatchObject({ status: 'closed', decision: 'money_went_back' });

    const refunding = await addSale('refunded', 'refund_pending');
    await db
      .insert(moneyMoves)
      .values({ saleId: refunding.saleId, kind: 'refund', amountCents: PRICE });
    const ref = fake.openChargeback(refunding.paymentRef);
    await copy(ref);
    fake.changeChargeback(ref, { status: 'lost' });
    await copy(ref);
    expect(await saleOf(refunding.saleId)).toBe('refunded/refunded');
    expect(await moneyOf(refunding.saleId)).toEqual({ charge: 'done', refund: 'cancelled' });
    expect(alarms()).toEqual([]);
  });

  it('with a word that nobody knows pays nobody, and calls a person until it is over', async () => {
    const { saleId, paymentRef } = await addSale('completed', 'payout_pending');
    const ref = fake.openChargeback(paymentRef);
    await copy(ref);
    fake.changeChargeback(ref, { isKnown: false }); // such as "prevented"
    await copy(ref);
    await copy(ref);
    expect([await saleOf(saleId), (await caseOf(ref))?.status, await jobsOf(saleId)]).toEqual([
      'completed/payout_pending',
      'open',
      0,
    ]);
    expect(alarms()).toEqual(['unknown_status', 'unknown_status']);
  });

  it('over another amount than the buyer paid follows the same rule, with one alarm', async () => {
    const { saleId, paymentRef } = await addSale();
    const ref = fake.openChargeback(paymentRef, { amountCents: 4_000 });
    await copy(ref);
    await copy(ref);
    expect([await saleOf(saleId), alarms()]).toEqual(['shipped/paid', ['other_amount']]);
    fake.changeChargeback(ref, { status: 'lost' });
    await copy(ref);
    await copy(ref);
    expect(await saleOf(saleId)).toBe('refunded/refunded');
    expect(alarms()).toEqual(['other_amount', 'other_amount']);
  });

  it('after our refund changes nothing, and asks a person for the proof', async () => {
    const { saleId, paymentRef } = await addSale('refunded', 'refunded');
    const ref = fake.openChargeback(paymentRef);
    await copy(ref);
    await copy(ref);
    expect([await saleOf(saleId), alarms()]).toEqual(['refunded/refunded', ['refunded_already']]);
    fake.changeChargeback(ref, { status: 'lost' });
    await copy(ref);
    expect([await saleOf(saleId), await jobsOf(saleId)]).toEqual(['refunded/refunded', 0]);
    expect(alarms()).toEqual(['refunded_already', 'refunded_already']); // we have paid twice
  });

  it('that meets our refund on its way calls a person, once', async () => {
    const { saleId, paymentRef } = await addSale('refunded', 'refund_pending');
    await db
      .insert(moneyMoves)
      .values({ saleId, kind: 'refund', amountCents: PRICE, status: 'sending' });
    const ref = fake.openChargeback(paymentRef);
    await copy(ref);
    expect(alarms()).toEqual(['refunded_already']);
    await db.update(sales).set({ paymentState: 'refunded' }).where(eq(sales.id, saleId));
    await copy(ref);
    fake.changeChargeback(ref, { status: 'won' }); // the proof was good enough
    await copy(ref);
    expect(alarms()).toEqual(['refunded_already']);
  });

  it('that only was a question when we refunded it calls a person once it is a real one', async () => {
    const { saleId, paymentRef } = await addSale('refunded', 'refund_pending');
    const ref = fake.openChargeback(paymentRef, { isRefundable: true });
    await copy(ref);
    await db.update(sales).set({ paymentState: 'refunded' }).where(eq(sales.id, saleId));
    await copy(ref);
    expect(alarms()).toEqual([]);
    fake.changeChargeback(ref, { isRefundable: false });
    await copy(ref);
    await copy(ref);
    expect([(await caseOf(ref))?.isRefundable, alarms()]).toEqual([false, ['refunded_already']]);
  });

  it('about a plan only calls a person', async () => {
    const paid = fake.addSubscription({ customerRef, plan: 'seller', priceCents: 3_000 });
    expect(paid).toBeDefined();
    const payment = fake.payments().find(({ saleId }) => saleId === null);
    const ref = fake.openChargeback(payment?.ref ?? '');
    await copy(ref);
    expect([await caseOf(ref), alarms()]).toEqual([undefined, ['case_of_no_sale']]);
  });

  it('says nothing about who it is in an alarm', async () => {
    const { paymentRef } = await addSale();
    await copy(fake.openChargeback(paymentRef, { isKnown: false }));
    const [error, context] = reportError.mock.calls[0] ?? [];
    expect(String(error)).toMatch(/^BankCaseAlarm: unknown_status: du_\w+$/);
    expect(context).toEqual({});
  });

  it('that is lost stays lost, however late an older answer comes', async () => {
    const { saleId, paymentRef } = await addSale();
    const ref = fake.openChargeback(paymentRef);
    const { promise: arrives, resolve: arrive } = Promise.withResolvers<void>();
    fake.disturbNext('readChargeback', arrives);
    const late = copy(ref); // reads "open" and hears it only later
    fake.changeChargeback(ref, { status: 'lost' });
    await copy(ref);
    arrive();
    await late;
    expect([(await caseOf(ref))?.status, await saleOf(saleId)]).toEqual([
      'lost',
      'refunded/refunded',
    ]);
  });

  it('is copied by many at once without a second row or a second step', async () => {
    for (let round = 0; round < 15; round += 1) {
      const { saleId, paymentRef } = await addSale();
      const ref = fake.openChargeback(paymentRef);
      const first = Array.from({ length: 4 }, () => copy(ref));
      if (round % 2 === 0) await first[0];
      fake.changeChargeback(ref, { status: 'lost' });
      await Promise.all([...first, ...Array.from({ length: 6 }, () => copy(ref))]);
      const ofSale = and(eq(chargebacks.saleId, saleId), eq(chargebacks.status, 'lost'));
      expect([await db.$count(chargebacks, ofSale), await saleOf(saleId)]).toEqual([
        1,
        'refunded/refunded',
      ]);
      expect(await jobsOf(saleId)).toBe(1);
    }
  });

  it('writes nothing when the provider does not answer, and can be tried again', async () => {
    const { paymentRef } = await addSale();
    const ref = fake.openChargeback(paymentRef);
    fake.disturbNext('readChargeback', 'not_sent');
    await expect(copy(ref)).rejects.toThrow('cannot be reached');
    expect(await caseOf(ref)).toBeUndefined();
    await copy(ref);
    expect((await caseOf(ref))?.status).toBe('open');
  });
});
