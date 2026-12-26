import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { isRunning, SALE_CHANGES, SALE_NEWS, saleAfter, type SaleChange } from '@app/domain';
import { and, eq, ne, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  addresses,
  auditLog,
  cards,
  createDatabase,
  createJobSender,
  createPool,
  type Database,
  disputes,
  items,
  type JobSender,
  lockSale,
  moneyMoves,
  moveSale,
  notifications,
  offers,
  reservations,
  type SaleRow,
  sales,
  sellerAccounts,
  sellerMembers,
  users,
  withTransaction,
} from '../src/index.ts';
import { createTestDatabase, type TestDatabase } from '../src/testing.ts';

let database: TestDatabase;
let pool: Pool;
let db: Database;
let jobs: JobSender;
const seller = { userId: randomUUID(), sellerId: randomUUID() };
const buyer = { userId: randomUUID(), addressId: randomUUID() };
const cardId = randomUUID();
beforeAll(async () => {
  database = await createTestDatabase(inject('databaseServerUrl'));
  pool = createPool(database.config, { applicationName: 'test', onConnectionError: () => {} });
  db = createDatabase(pool);
  jobs = createJobSender(database.config, () => {});
  for (const [id, handle] of [
    [seller.userId, 'the_seller'],
    [buyer.userId, 'the_buyer'],
  ] as const) {
    const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
    await db.insert(users).values({ id, handle, displayName: handle, ...age });
  }
  await db.insert(sellerAccounts).values({ id: seller.sellerId, ownerUserId: seller.userId });
  await db.insert(sellerMembers).values({ ...seller, role: 'owner' });
  await db.insert(cards).values({
    id: cardId,
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    setName: 'Chrome',
    insertName: '',
    cardNumber: '1',
    variation: '',
    parallel: '',
    player: 'Someone',
    identityKey: 'a card',
    searchWords: ['topps'],
    extraWords: 0,
    source: 'a list',
  });
  await db.insert(addresses).values({
    id: buyer.addressId,
    userId: buyer.userId,
    name: 'A',
    line1: 'B',
    city: 'C',
    region: 'TX',
    postalCode: '75201',
  });
});
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await database.drop();
});

/** A sale whose offer was just accepted: nobody has paid yet. */
async function addSale(): Promise<{ saleId: string; itemId: string }> {
  const [saleId, itemId, offerId] = [randomUUID(), randomUUID(), randomUUID()];
  await db.insert(items).values({
    id: itemId,
    sellerId: seller.sellerId,
    cardId,
    visibility: 'live',
    saleState: 'reserved',
  });
  const two = { itemId, sellerId: seller.sellerId, buyerId: buyer.userId };
  const shipping = { shippingPaidBy: 'buyer', shippingCents: 500 } as const;
  await db.insert(offers).values({
    ...two,
    id: offerId,
    madeBy: 'buyer',
    itemTitle: 'A card',
    channel: 'online',
    amountCents: 10_000,
    ...shipping,
    paymentMethodRef: 'pm_1',
    status: 'accepted',
    expiresAt: new Date(),
  });
  await db.insert(reservations).values({ itemId, buyerId: buyer.userId, offerId });
  await db.insert(sales).values({
    ...two,
    id: saleId,
    soldBy: seller.userId,
    offerId,
    channel: 'online',
    state: 'reserved',
    paymentState: 'processing',
    dueAt: new Date(Date.now() + 60_000),
    priceCents: 10_000,
    ...shipping,
    processingCents: 335,
    appFeeCents: 65,
    shipToId: buyer.addressId,
  });
  await db.insert(moneyMoves).values({
    saleId,
    kind: 'charge',
    amountCents: 10_500,
    paymentMethodRef: 'pm_1',
    providerRef: `pi_${saleId}`,
  });
  return { saleId, itemId };
}

const moveAs = (actorId: string | null, saleId: string, change: SaleChange) =>
  withTransaction(pool, async (tx) => {
    const locked = await lockSale(tx, saleId);
    if (locked === undefined) throw new Error('No sale');
    return moveSale(tx, jobs, { ...locked, change, actorId });
  });
/** The seller does these one after the other. The last answer: the sale, or undefined when it was not possible. */
async function move(saleId: string, ...changes: SaleChange[]): Promise<SaleRow | undefined> {
  let moved: SaleRow | undefined;
  for (const change of changes) moved = await moveAs(seller.userId, saleId, change);
  return moved;
}
/** Who has been told about a sale, and how often. */
const newsOf = async (saleId: string) => {
  const rows = await db.select().from(notifications).where(eq(notifications.groupId, saleId));
  const names = new Map<string, string>([
    [seller.userId, 'seller'],
    [buyer.userId, 'buyer'],
  ]);
  return rows
    .flatMap(({ userId, kind, count, refId }) =>
      Array.from({ length: count }, () => [names.get(userId), kind, refId === saleId].join(' ')),
    )
    .toSorted();
};
const itemOf = async (itemId: string) => {
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  return item && [item.saleState, item.visibility, item.version];
};
const moneyOf = async (saleId: string) => {
  const rows = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
  return Object.fromEntries(rows.map((row) => [row.kind, [row.status, row.amountCents]]));
};
const releaseOf = async (itemId: string) =>
  (await db.select().from(reservations).where(eq(reservations.itemId, itemId)))[0]?.releaseReason;
const jobsOf = async (saleId: string) =>
  (
    await database.query(
      `select count(*)::int as count from pgboss.job where name = 'payments.step' and data ->> 'saleId' = $1`,
      [saleId],
    )
  )[0]?.['count'];
const hoursLeft = (sale: SaleRow | undefined) =>
  sale?.dueAt ? Math.round((sale.dueAt.getTime() - Date.now()) / 3_600_000) : null;

/** The shortest way to each state of a sale. */
const WAYS: Record<string, SaleChange[]> = {
  'reserved/processing': [],
  'reserved/failed': ['not_paid'],
  'sold/paid': ['paid'],
  'shipped/paid': ['paid', 'shipped'],
  'delivered/paid': ['paid', 'shipped', 'delivered'],
  'disputed/paid': ['paid', 'shipped', 'dispute_opened'],
  'completed/payout_pending': ['paid', 'shipped', 'delivered', 'inspection_over'],
  'completed/paid_out': ['paid', 'shipped', 'delivered', 'inspection_over', 'transferred'],
  'refunded/refund_pending': ['paid', 'not_shipped'],
  'refunded/refunded': ['paid', 'not_shipped', 'refund_done'],
  'cancelled/cancelling': ['cancelled_by_buyer'],
  'cancelled/cancelled': ['given_up'],
  'cancelled/refund_pending': ['cancelled_by_buyer', 'was_taken'],
  'cancelled/refunded': ['cancelled_by_buyer', 'was_taken', 'refund_done'],
};

describe('every change in every state', () => {
  it.each(Object.entries(WAYS))(
    'is as the rules say, and the tables take it: %s',
    async (name, way) => {
      for (const change of SALE_CHANGES) {
        const { saleId, itemId } = await addSale();
        await move(saleId, ...way);
        const before = (await db.select().from(sales).where(eq(sales.id, saleId)))[0];
        if (before === undefined) throw new Error('No sale');
        expect(`${before.state}/${before.paymentState}`).toBe(name);
        const itemBefore = await itemOf(itemId);

        const to = saleAfter(before, change);
        const after = await move(saleId, change);
        const [stored] = await db.select().from(sales).where(eq(sales.id, saleId));
        const now = { state: stored?.state, paymentState: stored?.paymentState };
        expect([change, now]).toEqual([
          change,
          {
            state: to?.state ?? before.state,
            paymentState: to?.paymentState ?? before.paymentState,
          },
        ]);
        expect([change, after === undefined]).toEqual([change, to === undefined]);
        expect((await itemOf(itemId))?.[0]).toBe(to?.item ?? itemBefore?.[0]);
        // Nothing waits without an end, and nobody holds an item that is not waiting for money.
        expect(stored?.dueAt === null).toBe(!isRunning(stored?.state ?? 'completed'));
        expect((await releaseOf(itemId)) === null).toBe(stored?.state === 'reserved');
        const written = and(eq(auditLog.entityId, saleId), eq(auditLog.action, 'sale.changed'));
        expect(await db.$count(auditLog, written)).toBe(way.length + (to === undefined ? 0 : 1));
        // The seller has done all of it, so only the buyer is told, and only of what has happened.
        const done = to === undefined ? way : [...way, change];
        const kinds = done.flatMap((one) => SALE_NEWS[one]?.kind ?? []);
        expect(await newsOf(saleId)).toEqual(kinds.map((kind) => `buyer ${kind} true`).toSorted());
      }
    },
  );
});

it('tells the side that has not done it, and both when it was the clock or the provider', async () => {
  const steps = async (...actors: [SaleChange, string | null][]) => {
    const { saleId } = await addSale();
    for (const [change, actorId] of actors) await moveAs(actorId, saleId, change);
    return newsOf(saleId);
  };
  expect(await steps(['cancelled_by_buyer', buyer.userId])).toEqual(['seller sale_cancelled true']);
  expect(await steps(['given_up', null])).toEqual([
    'buyer sale_cancelled true',
    'seller sale_cancelled true',
  ]);
  const paid = ['buyer sale_paid true', 'seller sale_paid true'];
  expect(await steps(['paid', null])).toEqual(paid);
  expect(await steps(['paid', null], ['shipped', null], ['delivered', buyer.userId])).toEqual(
    [...paid, 'buyer sale_shipped true', 'seller sale_delivered true'].toSorted(),
  );
});

describe('what follows from a change', () => {
  it('gives each state its time, and a second failure gets no new one', async () => {
    const { windows } = businessConfig;
    const { saleId } = await addSale();
    const failed = await move(saleId, 'not_paid');
    expect([hoursLeft(failed), failed?.paymentProblem]).toEqual([
      windows.fixPaymentMinutes / 60,
      'declined',
    ]);
    expect(await move(saleId, 'not_paid')).toBeUndefined();
    const paid = await move(saleId, 'paid');
    expect([hoursLeft(paid), paid?.paymentProblem]).toEqual([windows.shipMinutes / 60, null]);
    expect(paid?.soldAt).not.toBeNull();
    expect(hoursLeft(await move(saleId, 'shipped'))).toBe(windows.deliveryMinutes / 60);
    expect(hoursLeft(await move(saleId, 'delivered'))).toBe(windows.inspectionMinutes / 60);
    expect(hoursLeft(await move(saleId, 'dispute_opened'))).toBe(windows.disputeAnswerMinutes / 60);
    const done = await move(saleId, 'dispute_rejected');
    expect([done?.dueAt, done?.completedAt !== null]).toEqual([null, true]);
  });

  it('pays the seller what is left, once, and nothing goes back', async () => {
    const { saleId, itemId } = await addSale();
    await move(saleId, 'paid', 'shipped', 'delivered', 'inspection_over');
    expect(await moneyOf(saleId)).toEqual({
      charge: ['done', 10_500],
      transfer: ['waiting', 10_100],
    });
    expect(await jobsOf(saleId)).toBe(1);
    expect(await itemOf(itemId)).toEqual(['completed', 'live', 1]);
    expect(await releaseOf(itemId)).toBe('sold');
  });

  it('gives the item back to the seller, private, when it was paid and never sent', async () => {
    for (const change of ['not_shipped', 'cancelled_by_seller', 'money_went_back'] as const) {
      const { saleId, itemId } = await addSale();
      const ended = await move(saleId, 'paid', change);
      expect(await itemOf(itemId)).toEqual(['available', 'private', 2]);
      expect(ended?.endedBecause).toBe(change);
    }
  });

  it('leaves the item for sale as it was when nobody had paid', async () => {
    for (const [change, reason] of [
      ['given_up', 'payment_failed'],
      ['cancelled_by_buyer', 'cancelled_by_buyer'],
      ['cancelled_by_seller', 'cancelled_by_seller'],
    ] as const) {
      const { saleId, itemId } = await addSale();
      const ended = await move(saleId, change);
      expect(await itemOf(itemId)).toEqual(['available', 'live', 1]);
      expect([ended?.endedBecause, await releaseOf(itemId), ended?.soldAt]).toEqual([
        change === 'given_up' ? 'payment_failed' : change,
        reason,
        null,
      ]);
    }
  });

  it('gives the buyer everything back, with the shipping', async () => {
    const { saleId } = await addSale();
    await move(saleId, 'paid', 'cancelled_by_seller');
    expect(await moneyOf(saleId)).toEqual({
      charge: ['done', 10_500],
      refund: ['waiting', 10_500],
    });
  });

  it('stops a payout that was not sent, and takes back one that was, when the bank takes the money', async () => {
    const setTransfer = (saleId: string, status: 'sending' | 'done') =>
      db
        .update(moneyMoves)
        .set({ status, providerRef: `tr_${saleId}` })
        .where(and(eq(moneyMoves.saleId, saleId), eq(moneyMoves.kind, 'transfer')));
    const way = ['paid', 'shipped', 'delivered', 'inspection_over'] as const;

    const waiting = await addSale();
    await move(waiting.saleId, ...way, 'money_went_back');
    expect(await moneyOf(waiting.saleId)).toMatchObject({ transfer: ['cancelled', 10_100] });

    // Asked for already. Only the provider knows, so nothing is decided here.
    const sending = await addSale();
    await move(sending.saleId, ...way);
    await setTransfer(sending.saleId, 'sending');
    await move(sending.saleId, 'money_went_back');
    expect(await moneyOf(sending.saleId)).toEqual({
      charge: ['done', 10_500],
      transfer: ['sending', 10_100],
    });

    const sent = await addSale();
    await move(sent.saleId, ...way);
    await setTransfer(sent.saleId, 'done');
    await move(sent.saleId, 'transferred', 'money_went_back');
    expect(await moneyOf(sent.saleId)).toMatchObject({ reversal: ['waiting', 10_100] });
    expect(await jobsOf(sent.saleId)).toBe(2);
  });

  it('closes an open dispute when the bank decides before us', async () => {
    const { saleId } = await addSale();
    await move(saleId, 'paid', 'shipped', 'dispute_opened');
    await db.insert(disputes).values({ saleId, reason: 'fake', note: 'x', status: 'admin' });
    await move(saleId, 'money_went_back');
    const [dispute] = await db.select().from(disputes).where(eq(disputes.saleId, saleId));
    expect(dispute).toMatchObject({ status: 'closed', decision: 'money_went_back' });
  });

  it('writes no job when the transaction fails', async () => {
    const { saleId } = await addSale();
    const failing = withTransaction(pool, async (tx) => {
      const locked = await lockSale(tx, saleId);
      if (locked === undefined) throw new Error('No sale');
      await moveSale(tx, jobs, { ...locked, change: 'cancelled_by_buyer', actorId: null });
      throw new Error('Something else went wrong');
    });
    await expect(failing).rejects.toThrow('Something else');
    expect([await jobsOf(saleId), (await moneyOf(saleId))['charge']]).toEqual([
      0,
      ['waiting', 10_500],
    ]);
  });
});

it('ends in one way when several want different things at the same moment', async () => {
  const ways: SaleChange[] = [
    'paid',
    'given_up',
    'cancelled_by_buyer',
    'cancelled_by_seller',
    'sold_at_booth',
  ];
  const winners = new Set<string>();
  for (let round = 0; round < 20; round += 1) {
    const { saleId, itemId } = await addSale();
    const order = ways.toSorted(() => Math.random() - 0.5);
    const results = await Promise.all(order.map((change) => move(saleId, change)));
    const first = results.filter((sale) => sale !== undefined);
    // Only a paid one can still be cancelled by the seller or sold at the booth.
    expect(first.length).toBeLessThanOrEqual(2);
    const [stored] = await db.select().from(sales).where(eq(sales.id, saleId));
    winners.add(`${stored?.state}/${stored?.paymentState}`);
    const active = and(eq(reservations.itemId, itemId), sql`${reservations.releasedAt} is null`);
    expect(await db.$count(reservations, active)).toBe(0);
  }
  expect(winners.size).toBeGreaterThan(1);
});

it('refuses in the tables what the rules never do', async () => {
  const { saleId } = await addSale();
  await move(saleId, 'paid', 'shipped', 'delivered', 'inspection_over');
  const isThis = eq(sales.id, saleId);
  for (const wrong of [
    { paymentState: 'refund_pending' },
    { state: 'refunded' },
    { state: 'shipped', paymentState: 'paid' }, // without a time
    { dueAt: new Date() },
    { shipToId: null },
    { shippingCents: 0 },
    { processingCents: 20_000 },
    { channel: 'booth' },
  ] as const) {
    await expect(db.update(sales).set(wrong).where(isThis)).rejects.toThrow('Failed query');
  }
  // One sale for each item, unless the others came to nothing.
  const [sale] = await db.select().from(sales).where(isThis);
  if (sale === undefined) throw new Error('No sale');
  const {
    chargedCents: _charged,
    sellerCents: _seller,
    offerId: _offer,
    buyerId: _buyer,
    ...row
  } = sale;
  const atBooth = {
    ...row,
    id: randomUUID(),
    channel: 'booth',
    paymentState: 'none',
    shippingPaidBy: null,
    shippingCents: 0,
    processingCents: 0,
    appFeeCents: 0,
    shipToId: null,
  } as const;
  await expect(db.insert(sales).values(atBooth)).rejects.toThrow('Failed query');
  await move(saleId, 'money_went_back');
  await db.insert(sales).values(atBooth);
  expect(await db.$count(sales, and(eq(sales.itemId, sale.itemId), ne(sales.id, saleId)))).toBe(1);
});
