import { businessConfig } from '@app/config';
import {
  auditLog,
  createJobSender,
  disputes,
  items,
  type JobSender,
  moneyMoves,
  sales,
  shipments,
  users,
  withTransaction,
} from '@app/db';
import { sendTestJob } from '@app/db/testing';
import type { DisputeState } from '@app/domain';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { advanceSales, countWaiting } from '../src/sales.ts';
import { startWorker } from '../src/worker.ts';
import { addSale } from './test-sales.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

const { windows } = businessConfig;
let inventory: TestInventory;
let jobs: JobSender;
const reportError = vi.fn<Parameters<typeof advanceSales>[0]['reportError']>();
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  jobs = createJobSender(inventory.database.config, () => {});
});
beforeEach(() => reportError.mockClear());
afterAll(async () => {
  await jobs.stop();
  await inventory.close();
});

const advance = (signal = new AbortController().signal) =>
  advanceSales({ pool: inventory.pool, jobs, reportError }, signal);

/** Where a sale is, whose turn it is, and how many minutes are left. */
async function now(saleId: string) {
  const { db } = inventory;
  const [row] = await db
    .select({ sale: sales, saleState: items.saleState, dispute: disputes, parcel: shipments })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .leftJoin(disputes, eq(disputes.saleId, sales.id))
    .leftJoin(shipments, eq(shipments.saleId, sales.id))
    .where(eq(sales.id, saleId));
  if (row === undefined) throw new Error('No sale');
  const { sale, saleState, dispute, parcel } = row;
  const money = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
  return {
    state: `${sale.state}/${sale.paymentState}`,
    item: saleState,
    because: sale.endedBecause,
    dispute: dispute && [dispute.reason, dispute.status, dispute.answer, dispute.decision],
    deliveredBy: parcel?.deliveredBy ?? null,
    minutesLeft:
      sale.dueAt === null ? null : Math.round((sale.dueAt.getTime() - Date.now()) / 60_000),
    money: money.map((move) => move.kind).toSorted(),
  };
}
const stepsOf = async (saleId: string) =>
  (
    await inventory.database.query(
      `select 1 from pgboss.job where name = 'payments.step' and data ->> 'saleId' = $1`,
      [saleId],
    )
  ).length;
const suspend = (userId: string, status: 'active' | 'suspended' = 'suspended') =>
  inventory.db.update(users).set({ status }).where(eq(users.id, userId));

const NONE = { because: null, dispute: null, deliveredBy: null };
/** What the clock does with each wait that is over (sections 1 and 5 of the contract). */
const ENDS = {
  'not sent': {
    from: { state: 'sold' },
    to: {
      ...NONE,
      state: 'refunded/refund_pending',
      item: 'available',
      because: 'not_shipped',
      minutesLeft: null,
      money: ['charge', 'refund'],
    },
  },
  'on its way for too long': {
    from: { state: 'shipped' },
    to: {
      ...NONE,
      state: 'delivered/paid',
      item: 'delivered',
      deliveredBy: 'deadline',
      minutesLeft: windows.inspectionMinutes,
      money: ['charge'],
    },
  },
  'looked at for 48 hours': {
    from: { state: 'delivered' },
    to: {
      ...NONE,
      state: 'completed/payout_pending',
      item: 'completed',
      minutesLeft: null,
      money: ['charge', 'transfer'],
    },
  },
  'the seller did not answer': {
    from: { state: 'disputed', dispute: { status: 'seller' } },
    to: {
      ...NONE,
      state: 'disputed/paid',
      item: 'disputed',
      dispute: ['fake', 'admin', 'none', null],
      minutesLeft: windows.adminReminderMinutes,
      money: ['charge'],
    },
  },
  'no admin has decided': {
    from: { state: 'disputed', dispute: { status: 'admin', answer: 'contest' } },
    to: {
      ...NONE,
      state: 'disputed/paid',
      item: 'disputed',
      dispute: ['fake', 'admin', 'contest', null],
      minutesLeft: windows.adminReminderMinutes,
      money: ['charge'],
    },
  },
  'the buyer did not send it back': {
    from: { state: 'disputed', dispute: { status: 'return', answer: 'return' } },
    to: {
      ...NONE,
      state: 'completed/payout_pending',
      item: 'completed',
      dispute: ['fake', 'closed', 'return', 'not_returned'],
      minutesLeft: null,
      money: ['charge', 'transfer'],
    },
  },
  'the seller did not say that it is back': {
    from: { state: 'disputed', dispute: { status: 'returning', answer: 'return' } },
    to: {
      ...NONE,
      state: 'refunded/refund_pending',
      item: 'refunded',
      because: 'dispute',
      dispute: ['fake', 'closed', 'return', 'refunded'],
      minutesLeft: null,
      money: ['charge', 'refund'],
    },
  },
} as const;

describe('the clock', () => {
  it.each(Object.entries(ENDS))('ends a wait, and not a minute before: %s', async (_, wait) => {
    const [early, late] = [
      await addSale(inventory, { ...wait.from, dueIn: 1 }),
      await addSale(inventory, { ...wait.from, dueIn: -1 }),
    ];
    const before = await now(early.saleId);
    await advance();
    expect(await now(early.saleId)).toEqual(before);
    expect(await now(late.saleId)).toEqual(wait.to);
    // The next minute changes nothing: the new wait has just begun, or it is over.
    await advance();
    expect(await now(late.saleId)).toEqual(wait.to);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('gives a card that was not sent back to the seller, private', async () => {
    const { saleId, itemId } = await addSale(inventory, { state: 'sold', dueIn: -1 });
    await advance();
    const [item] = await inventory.db.select().from(items).where(eq(items.id, itemId));
    expect(item).toMatchObject({ saleState: 'available', visibility: 'private' });
    expect(await stepsOf(saleId)).toBe(1);
  });

  it.each(['processing', 'failed'] as const)(
    'only asks the provider about a payment that is %s, and once',
    async (paymentState) => {
      const early = await addSale(inventory, { state: 'reserved', paymentState, dueIn: 1 });
      const late = await addSale(inventory, { state: 'reserved', paymentState, dueIn: -1 });
      await advance();
      await advance();
      expect(await now(late.saleId)).toMatchObject({
        state: `reserved/${paymentState}`,
        item: 'reserved',
        minutesLeft: -1,
      });
      expect([await stepsOf(early.saleId), await stepsOf(late.saleId)]).toEqual([0, 1]);
      await inventory.db
        .update(sales)
        .set({ dueAt: new Date(Date.now() + 600_000) })
        .where(eq(sales.id, late.saleId));
    },
  );

  it('lets an admin decide when the buyer or the owner is suspended at the end of the 48 hours', async () => {
    const check = {
      state: 'disputed/paid',
      item: 'disputed',
      dispute: ['check', 'admin', null, null],
      minutesLeft: windows.adminReminderMinutes,
      money: ['charge'],
    };
    const ofBuyer = await addSale(inventory, { state: 'delivered', dueIn: -1 });
    await suspend(ofBuyer.buyerId);
    await advance();
    expect(await now(ofBuyer.saleId)).toMatchObject(check);

    const ofOwner = await addSale(inventory, { state: 'delivered', dueIn: -1 });
    const [notSent, onItsWay] = [
      await addSale(inventory, { state: 'sold', dueIn: -1 }),
      await addSale(inventory, { state: 'shipped', dueIn: -1 }),
    ];
    await suspend(ofOwner.ownerId);
    await advance();
    expect(await now(ofOwner.saleId)).toMatchObject(check);
    // Nothing is decided for the seller here, so these go on as always.
    expect(await now(notSent.saleId)).toMatchObject({ state: 'refunded/refund_pending' });
    expect(await now(onItsWay.saleId)).toMatchObject({ state: 'delivered/paid' });
    await suspend(ofOwner.ownerId, 'active');
  });

  it('never pays for a card that an admin has taken down', async () => {
    const remove = (saleId: string) =>
      inventory.db
        .update(items)
        .set({ removedAt: new Date(), visibility: 'private' })
        .where(sql`${items.id} = (select item_id from app.sales where id = ${saleId})`);
    const delivered = await addSale(inventory, { state: 'delivered', dueIn: -1 });
    const notReturned = await addSale(inventory, {
      state: 'disputed',
      dueIn: -1,
      dispute: { status: 'return', answer: 'return' },
    });
    const cameBack = await addSale(inventory, {
      state: 'disputed',
      dueIn: -1,
      dispute: { status: 'returning', answer: 'return' },
    });
    const notSent = await addSale(inventory, { state: 'sold', dueIn: -1 });
    for (const { saleId } of [delivered, notReturned, cameBack, notSent]) await remove(saleId);
    await advance();
    expect(await now(delivered.saleId)).toMatchObject({
      state: 'disputed/paid',
      dispute: ['check', 'admin', null, null],
      money: ['charge'],
    });
    expect(await now(notReturned.saleId)).toMatchObject({
      state: 'disputed/paid',
      dispute: ['fake', 'admin', 'return', null],
      money: ['charge'],
    });
    // The buyer gets the money back, so there is nothing to stop.
    for (const { saleId } of [cameBack, notSent]) {
      expect(await now(saleId)).toMatchObject({ state: 'refunded/refund_pending' });
    }
  });

  it.each(['return', 'returning'] as const)(
    'also lets an admin decide when one of them is locked out during a return: %s',
    async (status) => {
      const dispute = { status, answer: 'return' } as const;
      const { saleId, buyerId } = await addSale(inventory, {
        state: 'disputed',
        dueIn: -1,
        dispute,
      });
      await suspend(buyerId);
      await advance();
      expect(await now(saleId)).toMatchObject({
        state: 'disputed/paid',
        dispute: ['fake', 'admin', 'return', null],
        minutesLeft: windows.adminReminderMinutes,
      });
    },
  );

  it('goes on with the others when one fails, and skips one that someone is changing', async () => {
    const broken = await addSale(inventory, { state: 'disputed', dueIn: -3 }); // without its dispute
    const held = await addSale(inventory, { state: 'shipped', dueIn: -2 });
    const last = await addSale(inventory, { state: 'shipped', dueIn: -1 });
    await withTransaction(inventory.pool, async (tx) => {
      await tx.select().from(items).where(eq(items.id, held.itemId)).for('update');
      await advance();
    });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[1]).toEqual({ queue: 'sales.advance' });
    expect((await now(held.saleId)).state).toBe('shipped/paid');
    expect((await now(last.saleId)).state).toBe('delivered/paid');
    await inventory.db.insert(disputes).values({
      saleId: broken.saleId,
      reason: 'fake',
      note: 'x',
      status: 'admin',
    });
    await advance();
    expect((await now(held.saleId)).state).toBe('delivered/paid');
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('stops between two sales when the worker stops', async () => {
    const { saleId } = await addSale(inventory, { state: 'shipped', dueIn: -1 });
    await advance(AbortSignal.abort());
    expect((await now(saleId)).state).toBe('shipped/paid');
    await advance();
    expect((await now(saleId)).state).toBe('delivered/paid');
  });

  it.each(['on its way for too long', 'looked at for 48 hours'] as const)(
    'moves each sale one step when several workers run at the same moment: %s',
    async (name) => {
      const { from, to } = ENDS[name];
      const all = await Promise.all(
        Array.from({ length: 12 }, () => addSale(inventory, { ...from, dueIn: -1 })),
      );
      await Promise.all([advance(), advance(), advance()]);
      await advance(); // what all of them skipped
      for (const { saleId } of all) {
        expect(await now(saleId)).toEqual(to);
        expect(await stepsOf(saleId)).toBe(to.minutesLeft === null ? 1 : 0);
      }
      expect(reportError).not.toHaveBeenCalled(); // a second step can also just fail
    },
  );

  it('writes down what it did, as nobody', async () => {
    const { saleId } = await addSale(inventory, {
      state: 'disputed',
      dueIn: -1,
      dispute: { status: 'return', note: 'a note that is private' },
    });
    await advance();
    const [dispute] = await inventory.db.select().from(disputes).where(eq(disputes.saleId, saleId));
    const entries = await inventory.db
      .select()
      .from(auditLog)
      .where(sql`${auditLog.entityId} in (${saleId}, ${dispute?.id})`);
    expect(entries.map(({ action, actorId }) => `${action} ${actorId}`).toSorted()).toEqual([
      'dispute.changed null',
      'sale.changed null',
    ]);
    expect(JSON.stringify(entries)).not.toContain('private');
  });
});

it('ends every wait but one, whatever way a sale takes', async () => {
  // The states of a dispute that the clock can meet. Nobody ever does anything.
  const statuses: DisputeState[] = ['seller', 'admin', 'return', 'returning'];
  const waits = [
    ...(['sold', 'shipped', 'delivered'] as const).map((state) => ({ state, dueIn: 0 })),
    ...statuses.map((status) => ({ state: 'disputed' as const, dueIn: 0, dispute: { status } })),
  ];
  const ends: string[] = [];
  for (const wait of waits) {
    const { saleId } = await addSale(inventory, wait);
    for (let step = 0; step < 5; step += 1) {
      await inventory.db
        .update(sales)
        .set({ dueAt: sql`case when ${sales.dueAt} is not null then now() end` })
        .where(eq(sales.id, saleId));
      await advance();
    }
    ends.push((await now(saleId)).state);
  }
  expect(ends).toEqual([
    'refunded/refund_pending',
    'completed/payout_pending',
    'completed/payout_pending',
    'disputed/paid', // the seller did not answer, so an admin has to
    'disputed/paid',
    'completed/payout_pending',
    'refunded/refund_pending',
  ]);
});

it('counts what waits for an admin, for the alarm', async () => {
  const { db } = inventory;
  await db.update(disputes).set({ status: 'seller' }).where(eq(disputes.status, 'admin'));
  expect(await countWaiting(db)).toEqual({ disputes: 0, oldestHours: 0 });
  for (const hours of [3, 50]) {
    const createdAt = new Date(Date.now() - hours * 3_600_000 - 60_000);
    const dispute = { status: 'admin', createdAt } as const;
    await addSale(inventory, { state: 'disputed', dueIn: 60, dispute });
  }
  expect(await countWaiting(db)).toEqual({ disputes: 2, oldestHours: 50 });
});

it('runs as a job each minute', async () => {
  const { database } = inventory;
  const { saleId } = await addSale(inventory, { state: 'delivered', dueIn: -1 });
  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError,
    graders: [],
    notifiers: [],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  await sendTestJob(database, 'sales.advance', {});
  await expect
    .poll(async () => (await now(saleId)).state, { timeout: 8_000 })
    .toBe('completed/payout_pending');
  const [schedule] = await database.query(
    `select cron from pgboss.schedule where name = 'sales.advance'`,
  );
  expect(schedule).toEqual({ cron: '* * * * *' });
  await worker.stop(1_000);
}, 15_000);
