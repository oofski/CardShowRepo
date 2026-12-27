import { randomUUID } from 'node:crypto';

import {
  addresses,
  createJobSender,
  items,
  type JobSender,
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
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseStorage, ProviderRefusedError } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it, vi } from 'vitest';

import { checkPayments } from '../src/payments.ts';
import { startWorker } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

const payments = createFakePayments();
let inventory: TestInventory;
let jobs: JobSender;
const buyerId = randomUUID();
const shipToId = randomUUID();
let customerRef: string;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  const { db, database } = inventory;
  jobs = createJobSender(database.config, () => {});
  ({ customerRef } = await payments.provider.createCustomer({ userId: buyerId }));
  const { accountRef } = await payments.provider.createSellerAccount({
    sellerId: 'seller',
    email: 'seller@example.com',
    handle: 'seller',
  });
  payments.changeSeller(accountRef, { enabled: true, need: null });
  await db.update(sellerAccounts).set({ providerAccountId: accountRef, payoutsEnabled: true });
  await db.insert(users).values({
    id: buyerId,
    handle: 'buyer',
    displayName: 'Buyer',
    ageConfirmed: 18,
    ageConfirmedAt: new Date(),
    providerCustomerId: customerRef,
  });
  const place = { line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' };
  await db.insert(addresses).values({ id: shipToId, userId: buyerId, name: 'Buyer', ...place });
});
afterAll(async () => {
  await jobs.stop();
  await inventory.close();
});

/** A sale whose offer was just accepted, without its job. */
async function addSale(): Promise<string> {
  const { db, addItem } = inventory;
  const itemId = await addItem({ saleState: 'reserved' });
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  const [seller] = await db.select().from(sellerAccounts);
  if (item === undefined || seller === undefined) throw new Error('No item');
  const [saleId, offerId] = [randomUUID(), randomUUID()];
  const two = { itemId, sellerId: item.sellerId, buyerId, channel: 'online' as const };
  const paymentMethodRef = payments.addCard(customerRef);
  await db.insert(offers).values({
    ...two,
    id: offerId,
    itemTitle: 'A card',
    amountCents: 10_000,
    madeBy: 'buyer',
    shippingPaidBy: 'seller',
    status: 'accepted',
    expiresAt: new Date(),
    paymentMethodRef,
  });
  await db.insert(reservations).values({ itemId, buyerId, offerId });
  await db.insert(sales).values({
    ...two,
    id: saleId,
    soldBy: seller.ownerUserId,
    offerId,
    state: 'reserved',
    paymentState: 'processing',
    dueAt: new Date(Date.now() + 60_000),
    priceCents: 10_000,
    shippingPaidBy: 'seller',
    processingCents: 320,
    appFeeCents: 80,
    shipToId,
  });
  await db
    .insert(moneyMoves)
    .values({ saleId, kind: 'charge', amountCents: 10_000, paymentMethodRef });
  return saleId;
}
const paymentStateOf = async (saleId: string) =>
  (await inventory.db.select().from(sales).where(eq(sales.id, saleId)))[0]?.paymentState;
const jobsFor = async (saleId: string) => {
  const rows = await inventory.database.query(
    `select from pgboss.job where name = 'payments.step' and data ->> 'saleId' = $1`,
    [saleId],
  );
  return rows.length;
};
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const setRows = (saleId: string, values: Partial<typeof moneyMoves.$inferInsert>) =>
  inventory.db.update(moneyMoves).set(values).where(eq(moneyMoves.saleId, saleId));

it('finds money that has not moved for ten minutes, once for each sale', async () => {
  const { pool } = inventory;
  const deps = {
    pool,
    jobs,
    payments: payments.provider,
    reportError: () => {},
    logger: { warn: () => {} },
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  };
  const [stuck, asked, fresh, done] = [
    await addSale(),
    await addSale(),
    await addSale(),
    await addSale(),
  ];
  await setRows(stuck, { updatedAt: minutesAgo(10) });
  await setRows(asked, { updatedAt: minutesAgo(10), status: 'sending' });
  await setRows(fresh, { updatedAt: minutesAgo(9) });
  await setRows(done, { updatedAt: minutesAgo(10), status: 'cancelled' });
  await checkPayments(deps);
  await checkPayments(deps);
  const counts = await Promise.all([stuck, asked, fresh, done].map(jobsFor));
  expect(counts).toEqual([1, 1, 0, 0]);
});

it('charges, pays out and gives back in the worker, also what nobody has asked for', async () => {
  const { database, pool } = inventory;
  const [first, second] = [await addSale(), await addSale()];
  // A long outage: the job is gone, and only the row still knows.
  await setRows(second, { updatedAt: minutesAgo(60) });
  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: () => {},
    graders: [],
    notifiers: [],
    payments: payments.provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  await sendTestJob(database, 'payments.step', { saleId: first });
  await sendTestJob(database, 'payments.check', {});
  const wait = { timeout: 12_000, interval: 100 };
  for (const saleId of [first, second]) {
    await expect.poll(() => paymentStateOf(saleId), wait).toBe('paid');
  }

  await withTransaction(pool, async (tx) => {
    for (const saleId of [first, second]) {
      const changes =
        saleId === first
          ? (['shipped', 'delivered', 'inspection_over'] as const)
          : (['not_shipped'] as const);
      for (const change of changes) {
        const locked = await lockSale(tx, saleId);
        if (locked === undefined) throw new Error('No sale');
        await moveSale(tx, jobs, { ...locked, change, actorId: null });
      }
    }
  });
  await expect.poll(() => paymentStateOf(first), wait).toBe('paid_out');
  await expect.poll(() => paymentStateOf(second), wait).toBe('refunded');
  await worker.stop(1_000);
  const kept = [first, second].map((saleId) =>
    payments
      .payments()
      .map((one) => (one.saleId === saleId ? one.paidCents - one.refundedCents : 0)),
  );
  expect(kept.map((cents) => cents.reduce((sum, one) => sum + one, 0))).toEqual([10_000, 0]);
  expect((await payments.provider.findTransfer(first))?.amountCents).toBe(9_600);
  expect(await payments.provider.findTransfer(second)).toBeUndefined();
}, 40_000);

it('reports each of 100 sales that need a person, and only ten of 100 jobs that fail alike', async () => {
  const { database, pool } = inventory;
  const reported: string[] = [];
  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: (error) => {
      const { name, code } = error as Error & { code?: string };
      reported.push(`${name} ${code}`);
    },
    graders: [],
    notifiers: [],
    payments: payments.provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  const refusal = new ProviderRefusedError('Test', 'some_word');
  vi.spyOn(payments.provider, 'createPayment').mockRejectedValue(refusal);
  const saleIds: string[] = [];
  for (let i = 0; i < 100; i += 1) saleIds.push(await addSale());
  const unknown = Array.from({ length: 100 }, () => randomUUID());
  await withTransaction(pool, async (tx) => {
    for (const saleId of [...saleIds, ...unknown]) await jobs.send(tx, 'payments.step', { saleId });
  });

  const failed = `select count(*)::int as n from pgboss.job
    where name = 'payments.step' and retry_count + (state = 'retry')::int > 0`;
  const isDone = async () => [
    reported.filter((one) => one === 'SaleProblem some_word').length,
    (await database.query(failed))[0]?.['n'],
  ];
  await expect.poll(isDone, { timeout: 30_000, interval: 50 }).toEqual([100, 100]);
  await worker.stop(5_000);
  expect(reported.filter((one) => one === 'Error undefined')).toHaveLength(10);
  expect(reported).toHaveLength(110);
}, 60_000);

it('is done with a job without a key, and says in the log that something waits', async () => {
  const { database } = inventory;
  const lines: string[] = [];
  const reportError = vi.fn<() => void>();
  const worker = await startWorker({
    database: database.config,
    logger: createLogger(
      { service: 'worker', level: 'warn', rawErrorMessages: false },
      { write: (line) => void lines.push(line) },
    ),
    reportError,
    graders: [],
    notifiers: [],
    payments: createFakePayments({ isOn: false, canAsk: false }).provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  const saleId = await addSale();
  await sendTestJob(database, 'payments.step', { saleId });
  const ofSale = `select state from pgboss.job
    where name = 'payments.step' and data ->> 'saleId' = '${saleId}'`;
  const done = [{ state: 'completed' }];
  await expect.poll(() => database.query(ofSale), { timeout: 12_000 }).toEqual(done);
  await worker.stop(1_000);
  expect(await paymentStateOf(saleId)).toBe('processing');
  expect(lines.join('')).toContain('no key for the payment provider, so something waits');
  expect(reportError).not.toHaveBeenCalled();
}, 20_000);
