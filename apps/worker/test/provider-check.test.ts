import { randomUUID } from 'node:crypto';

import { chargebacks, disputes, moneyMoves, sales, sellerAccounts, subscriptions } from '@app/db';
import { copyChargeback } from '@app/payments';
import { ProviderUnavailableError } from '@app/providers';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { checkProvider } from '../src/provider-check.ts';
import { startTestMoney, type TestMoney } from './test-money.ts';

// It has its own tests. Here it only matters which chargebacks it is asked about.
vi.mock(import('@app/payments'), async (original) => ({
  ...(await original()),
  copyChargeback: vi.fn<typeof copyChargeback>(),
}));

const DAY = 24 * 60 * 60_000;
const NOON = new Date('2026-12-26T12:23:00Z');
/** The hour of the alarms. */
const MORNING = new Date('2026-12-26T14:23:00Z');

let money: TestMoney;
beforeAll(async () => {
  money = await startTestMoney(inject('databaseServerUrl'));
});
afterAll(() => money.close());
beforeEach(async () => {
  vi.mocked(copyChargeback).mockReset();
  money.deps.reportError.mockClear();
  await money.database.query('truncate app.sales, app.subscriptions cascade');
  await money.database.query('delete from pgboss.job');
  await money.db
    .update(sellerAccounts)
    .set({ billingCustomerId: null, providerAccountId: null, providerCheckedAt: null });
});

const check = (now = NOON) => checkProvider(money.deps, new AbortController().signal, now);
const copied = () => vi.mocked(copyChargeback).mock.calls.map(([, ref]) => ref);
const ago = (days: number) => new Date(Date.now() - days * DAY);

describe('chargebacks', () => {
  const addRow = (saleId: string, providerRef: string, status: 'open' | 'won' | 'lost') =>
    money.db.insert(chargebacks).values({
      saleId,
      providerRef,
      status,
      isRefundable: false,
      amountCents: 100,
      reason: 'fraudulent',
    });

  it('that are open, new or changed are looked at again, and no others', async () => {
    const { fake } = money;
    const open = await money.addSale();
    await addRow(open.saleId, 'du_long_ago', 'open'); // not in the list of the last days any more
    const missed = await money.addSale();
    const missedRef = fake.openChargeback(missed.paymentRef);
    const [won, same] = [await money.addSale(), await money.addSale()];
    const wonRef = fake.openChargeback(won.paymentRef);
    await addRow(won.saleId, wonRef, 'open');
    fake.changeChargeback(wonRef, { status: 'won' });
    const sameRef = fake.openChargeback(same.paymentRef);
    fake.changeChargeback(sameRef, { status: 'won' });
    await addRow(same.saleId, sameRef, 'won');
    // Of a plan, and so not of a sale.
    const { customerRef } = await fake.provider.createCustomer({ userId: randomUUID() });
    fake.addSubscription({ customerRef, plan: 'seller', priceCents: 3_000 });
    fake.openChargeback(fake.payments().at(-1)?.ref ?? '');

    await check();
    expect(copied().toSorted()).toEqual(['du_long_ago', missedRef, wonRef].toSorted());
    expect(money.deps.reportError).not.toHaveBeenCalled();
  });

  it('that fail do not stop the others, or the rest', async () => {
    const [one, two] = [await money.addSale(), await money.addSale()];
    await addRow(one.saleId, 'du_1', 'open');
    await addRow(two.saleId, 'du_2', 'open');
    money.fake.refundByHand(two.paymentRef);
    vi.mocked(copyChargeback).mockRejectedValueOnce(new Error('away'));
    await check();
    expect(copied()).toHaveLength(2);
    expect(await money.jobsIn('payments.step')).toEqual([{ saleId: two.saleId }]);
    expect(money.deps.reportError.mock.calls).toEqual([
      [new Error('away'), { queue: 'provider.check' }],
    ]);
  });
});

describe('refunds', () => {
  it('by hand and those that failed later are looked at, and no others', async () => {
    const [paid, paidOut, known, failed] = [
      await money.addSale('sold', 'paid'),
      await money.addSale('completed', 'paid_out'),
      await money.addSale('refunded', 'refunded'),
      await money.addSale('refunded', 'refunded'),
    ];
    await money.addSale(); // no refund at all
    for (const { paymentRef } of [paid, paidOut, known]) money.fake.refundByHand(paymentRef);
    money.fake.finishRefund(money.fake.refundByHand(failed.paymentRef), 'failed');
    await check();
    const wanted = [paid, paidOut, failed].map(({ saleId }) => saleId).toSorted();
    const stepped = async () =>
      (await money.jobsIn('payments.step')).map((job) => (job as { saleId: string }).saleId);
    expect((await stepped()).toSorted()).toEqual(wanted);
    await check(); // the jobs of the last hour still wait
    expect(await stepped()).toHaveLength(3);
  });
});

describe('sellers', () => {
  const addAt = (checkedAt: Date | null, refs = {}) => {
    const id = randomUUID();
    const both = { providerAccountId: `acct_${id}`, billingCustomerId: `cus_${id}` };
    return money.addSeller({ ...both, ...refs, providerCheckedAt: checkedAt });
  };
  const synced = async () =>
    (await money.jobsIn('sellers.sync')) as { sellerId: string; what: string }[];

  it('that nobody has looked at for a day are read again', async () => {
    const [never, yesterday] = [await addAt(null), await addAt(ago(1.01))];
    await addAt(ago(0.99));
    await money.addSeller(); // has nothing at the provider
    const onlyPlan = await addAt(null, { providerAccountId: null });
    const onlyPayouts = await addAt(null, { billingCustomerId: null });
    await check();
    const jobs = await synced();
    const whatOf = (id: string) =>
      jobs.filter(({ sellerId }) => sellerId === id).map(({ what }) => what);
    expect([never, yesterday, onlyPlan, onlyPayouts].map((id) => whatOf(id).toSorted())).toEqual([
      ['payouts', 'plan'],
      ['payouts', 'plan'],
      ['plan'],
      ['payouts'],
    ]);
    expect(jobs).toHaveLength(6);
    await check();
    expect(await synced()).toHaveLength(6);
  });

  it('with a page or a renewal that waited too long are read now', async () => {
    const addPlan = async (values: Partial<typeof subscriptions.$inferInsert>) => {
      const sellerId = await addAt(new Date());
      await money.db.insert(subscriptions).values({
        sellerId,
        plan: 'seller',
        priceCents: 3_000,
        checkoutExpiresAt: ago(20),
        providerSubscriptionId: values.state === undefined ? null : `sub_${sellerId}`,
        periodEndsAt: new Date(),
        ...values,
      });
      return sellerId;
    };
    const page = await addPlan({});
    const unpaid = await addPlan({ state: 'past_due', pastDueSince: ago(14.01) });
    await addPlan({ checkoutExpiresAt: new Date(Date.now() + DAY) });
    await addPlan({ state: 'past_due', pastDueSince: ago(13.99) });
    await addPlan({ state: 'active' });
    await addPlan({ state: 'ended' });
    await check();
    expect((await synced()).toSorted((a, b) => a.sellerId.localeCompare(b.sellerId))).toEqual(
      [page, unpaid].toSorted().map((sellerId) => ({ sellerId, what: 'plan' })),
    );
  });

  it('are 200 at a time, the oldest first', async () => {
    await money.database.query(
      `with people as (
         insert into app.users (id, handle, display_name, age_confirmed, age_confirmed_at)
         select gen_random_uuid(), 'many_' || n, 'Many', 18, now() from generate_series(1, 210) n
         returning id)
       insert into app.seller_accounts (owner_user_id, provider_account_id, provider_checked_at)
       select id, 'acct_' || id, now() - interval '2 days' from people`,
    );
    const oldest = await addAt(ago(9)); // and never first in the table
    const never = await addAt(null);
    await check();
    const jobs = await synced();
    expect(new Set(jobs.map(({ sellerId }) => sellerId)).size).toBe(200);
    for (const id of [oldest, never]) {
      expect(jobs.filter(({ sellerId }) => sellerId === id)).toHaveLength(2);
    }
  });
});

it('goes on with the sellers when the provider does not answer', async () => {
  await money.addSeller({ providerAccountId: 'acct_1' });
  money.fake.isDown = true;
  try {
    await check();
  } finally {
    money.fake.isDown = false;
  }
  expect(await money.jobsIn('sellers.sync')).toHaveLength(1);
  const errors = money.deps.reportError.mock.calls.map(([error]) => error);
  expect(errors).toHaveLength(2);
  for (const error of errors) expect(error).toBeInstanceOf(ProviderUnavailableError);
});

it('stops between two parts when the worker stops', async () => {
  await money.addSeller({ providerAccountId: 'acct_2' });
  await checkProvider(money.deps, AbortSignal.abort(), NOON);
  expect(await money.jobsIn('sellers.sync')).toEqual([]);
});

describe('the alarm', () => {
  const alarms = () =>
    money.deps.reportError.mock.calls.map(([error]) => {
      const { name, code } = error as Error & { code: string };
      return [name, code];
    });
  type Move = typeof moneyMoves.$inferInsert;
  const addMove = (saleId: string, move: Pick<Move, 'kind' | 'status'>, days: number) =>
    money.db.insert(moneyMoves).values({ saleId, amountCents: 100, ...move, createdAt: ago(days) });
  const ageCharge = (saleId: string, days: number) =>
    money.db
      .update(moneyMoves)
      .set({ createdAt: ago(days) })
      .where(eq(moneyMoves.saleId, saleId));

  it('is one a day, with numbers only', async () => {
    const [charge, failing, late] = [
      await money.addSale('reserved', 'processing'),
      await money.addSale('reserved', 'failed'),
      await money.addSale('reserved', 'failed'),
    ];
    for (const { saleId } of [charge, failing, late]) await ageCharge(saleId, 1.1);
    // This buyer had their day, and nobody could stop the payment.
    await money.db
      .update(sales)
      .set({ dueAt: ago(0.1) })
      .where(eq(sales.id, late.saleId));
    const [refund, failedRefund, transfer, loss, caseOpen] = [
      await money.addSale('refunded', 'refund_pending'),
      await money.addSale('refunded', 'refund_pending'),
      await money.addSale('completed', 'payout_pending'),
      await money.addSale('refunded', 'refunded'),
      await money.addSale('shipped', 'paid'),
    ];
    await addMove(refund.saleId, { kind: 'refund', status: 'sending' }, 1.1);
    await addMove(failedRefund.saleId, { kind: 'refund', status: 'failed' }, 3);
    await addMove(transfer.saleId, { kind: 'transfer', status: 'waiting' }, 31);
    await addMove(loss.saleId, { kind: 'reversal', status: 'failed' }, 40);
    const chargeback = { isRefundable: false, amountCents: 100, reason: 'fraudulent' };
    for (const [days, status] of [
      [2, 'open'],
      [4, 'open'],
      [2, 'won'],
      [-1, 'open'],
    ] as const) {
      const respondBy = ago(-days);
      const row = { ...chargeback, saleId: caseOpen.saleId, providerRef: randomUUID() };
      await money.db.insert(chargebacks).values({ ...row, status, respondBy });
    }
    await check();
    expect(alarms()).toEqual([]);
    await check(MORNING);
    expect(alarms()).toEqual([
      ['MoneyAlarm', 'charges.2-refunds.1-transfers.1-failed.1-bank_cases.1'],
    ]);
  });

  it('counts all that waits without a key, and nobody asks the provider then', async () => {
    await money.addSeller({ providerAccountId: 'acct_3' });
    await money.addSale('reserved', 'processing');
    const refund = await money.addSale('refunded', 'refund_pending');
    await addMove(refund.saleId, { kind: 'refund', status: 'waiting' }, 0);
    const transfer = await money.addSale('completed', 'payout_pending');
    await addMove(transfer.saleId, { kind: 'transfer', status: 'sending' }, 0);
    await check(MORNING);
    expect(alarms()).toEqual([]); // with a key it moves by itself
    await money.database.query('delete from pgboss.job');
    money.fake.canAsk = false;
    onTestFinished(() => void (money.fake.canAsk = true));
    await check();
    expect(alarms()).toEqual([]);
    await check(MORNING);
    expect(alarms()).toEqual([['MoneyAlarm', 'charges.1-refunds.1-transfers.1']]);
    expect(await money.jobsIn('sellers.sync')).toEqual([]);
  });

  it('also tells of the disputes that only an admin can end', async () => {
    const report = { reason: 'fake', note: 'x' } as const;
    const [asked, waiting] = [
      await money.addSale('disputed', 'paid'),
      await money.addSale('disputed', 'paid'),
    ];
    await money.db.insert(disputes).values([
      { ...report, saleId: asked.saleId, status: 'seller' },
      { ...report, saleId: waiting.saleId, status: 'admin', createdAt: ago(2.01) },
    ]);
    await check();
    expect(alarms()).toEqual([]);
    await check(MORNING);
    expect(alarms()).toEqual([['MoneyAlarm', 'disputes.1-oldestHours.48']]);
  });

  it('is none when nothing waits too long', async () => {
    const [charge, refund, transfer] = [
      await money.addSale('reserved', 'processing'),
      await money.addSale('refunded', 'refund_pending'),
      await money.addSale('completed', 'payout_pending'),
    ];
    await ageCharge(charge.saleId, 0.9);
    await addMove(refund.saleId, { kind: 'refund', status: 'waiting' }, 0.9);
    await addMove(transfer.saleId, { kind: 'transfer', status: 'waiting' }, 29);
    await check(MORNING);
    expect(alarms()).toEqual([]);
  });
});
