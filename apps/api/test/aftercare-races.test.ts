import { setTimeout } from 'node:timers/promises';

import {
  createJobSender,
  createPool,
  type JobSender,
  lockSale,
  moneyMoves,
  moveSale,
  ratings,
  shipments,
  withTransaction,
} from '@app/db';
import type { SaleChange } from '@app/domain';
import { copyChargeback } from '@app/payments';
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, expect, inject, it } from 'vitest';

// oxlint-disable-next-line no-restricted-imports -- the real clock has to run against real requests
import { advanceSales } from '../../worker/src/sales.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, NUMBER, times } from './test-deals.ts';

let api: TestApi;
let deals: ReturnType<typeof dealTools>;
let pool: Pool;
let jobs: JobSender;
let admins: Person[];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
  const { config } = api.database;
  pool = createPool(config, { applicationName: 'worker', onConnectionError: () => {} });
  jobs = createJobSender(config, () => {});
  admins = await times(2, () => api.addPerson({}, { isAdmin: true }));
});
afterEach(() => api.reportError.mockClear());
afterAll(async () => {
  await jobs.stop();
  await pool.end();
  await api.close();
});

const ROUNDS = 25;
const reportError = (error: unknown) => api.reportError(error, {});
const clock = () =>
  advanceSales({ pool, jobs, reportError }, new AbortController().signal).then(() => 'clock');
/** What the routes for cancelling and for a sale at the table do. */
const step = (saleId: string, change: SaleChange) =>
  withTransaction(pool, async (tx) => {
    const locked = await lockSale(tx, saleId);
    if (locked === undefined) throw new Error('No sale');
    const moved = await moveSale(tx, jobs, { ...locked, change, actorId: null });
    return moved === undefined ? 'too late' : change;
  });

/** All at once, but each up to a few milliseconds later, so that everyone wins at times. */
const race = (...acts: (() => Promise<{ statusCode: number } | string>)[]) =>
  Promise.all(
    acts.map(async (act) => {
      await setTimeout(Math.random() * 12);
      const result = await act();
      return typeof result === 'string' ? result : codeOf(result as Parameters<typeof codeOf>[0]);
    }),
  );

/** A request needs a few milliseconds longer to reach the item than our own calls. */
const later = (act: () => Promise<string>) => () => setTimeout(8).then(act);

/** Everything that must be true after any race, for all sales in the tables. */
async function findWrong(): Promise<unknown[]> {
  const wrong = await api.database.query(`
    select s.id, s.state, s.payment_state, i.sale_state from app.sales s
    join app.items i on i.id = s.item_id
    where (s.state = 'disputed') <> exists (
        select from app.disputes d where d.sale_id = s.id and d.status <> 'closed')
      or (s.state not in ('refunded', 'cancelled') and i.sale_state <> s.state)
      -- the money goes one way, and only when the deal is over
      or (select count(*) from app.money_moves m where m.sale_id = s.id and m.kind in ('refund', 'transfer')
          and m.status <> 'cancelled') <> case when s.payment_state in ('refund_pending', 'payout_pending') then 1 else 0 end
      or (s.state = 'refunded' and exists (select from app.money_moves m
          where m.sale_id = s.id and m.kind = 'transfer' and m.status <> 'cancelled'))
      or (s.state = 'shipped') and exists (select from app.shipments p
          where p.sale_id = s.id and p.direction = 'to_buyer' and p.delivered_at is not null)
      -- the seller has the card or the money
      or exists (select from app.disputes d join app.shipments p on p.sale_id = d.sale_id
          where d.sale_id = s.id and d.decision = 'withdrawn' and p.direction = 'to_seller')
      or (s.state = 'delivered') and exists (select from app.shipments p
          where p.sale_id = s.id and p.direction = 'to_buyer' and p.delivered_at is null and p.replaced_at is null)`);
  return [...wrong, ...api.reportError.mock.calls]; // a deadlock, or a 500
}
/** The ways in which it ended. Goes on until there are so many, or the race was none. */
async function play(ends: number, round: () => Promise<string>): Promise<string[]> {
  const seen = new Set<string>();
  for (let count = 0; count < ROUNDS || (seen.size < ends && count < 10 * ROUNDS); count += 1) {
    seen.add(await round());
    expect(await findWrong()).toEqual([]);
  }
  return [...seen].toSorted();
}
const stateOf = async (saleId: string) => (await deals.stateOf(saleId)).sale;

it('a problem that is reported when the 48 hours end stops the payout, or comes too late', async () => {
  const ends = await play(2, async () => {
    const { buyer, saleId } = await deals.addDeal('delivered', { dueIn: 0.0002 });
    await deals.addPhotoOf({ saleId }, buyer);
    const report = () =>
      deals.post(buyer, `/sales/${saleId}/dispute`, { reason: 'fake', note: 'x' });
    const answers = await race(report, clock, report, clock);
    await clock();
    const state = await stateOf(saleId);
    const reports = answers.filter((_, index) => index % 2 === 0).toSorted();
    const isReported = answers.includes('201');
    expect(state).toBe(isReported ? 'disputed/paid' : 'completed/payout_pending');
    // The later one can be the first that locks the sale, and is too late. The earlier one still counts.
    expect(
      isReported ? ['200, 201', '201, 409 too_late'] : ['409 too_late, 409 too_late'],
    ).toContain(reports.join(', '));
    return state;
  });
  expect(ends).toEqual(['completed/payout_pending', 'disputed/paid']);
});

it('two admins who decide differently: one counts, and the other learns of it', async () => {
  const ends = await play(3, async () => {
    const { owner, saleId, disputeId } = await deals.addDisputed({ status: 'admin' });
    await api.addAddress(owner.id);
    const decisions = ['refund', 'complete', 'return'].toSorted(() => Math.random() - 0.5);
    const [mine = '', theirs = ''] = decisions;
    const decide = (who: Person | undefined, decision: string) => () =>
      who === undefined
        ? Promise.reject(new Error('No admin'))
        : deals.post(who, `/admin/disputes/${disputeId}/decision`, { decision, note: 'x' });
    const answers = await race(decide(admins[0], mine), decide(admins[1], theirs));
    expect(answers.toSorted()).toEqual(['200', '409 already_decided']);
    return stateOf(saleId);
  });
  expect(ends).toEqual(['completed/payout_pending', 'disputed/paid', 'refunded/refund_pending']);
});

it('a card is sent, or the buyer gets the money back: never both', async () => {
  const ends = await play(2, async () => {
    const { owner, staff, saleId } = await deals.addDeal('sold', { dueIn: -1 });
    const ship = (who: Person) => () =>
      deals.post(who, `/sales/${saleId}/shipment`, { carrier: 'ups', trackingNumber: NUMBER });
    const answers = await race(
      ship(owner),
      ship(staff),
      later(() => step(saleId, 'cancelled_by_seller')),
      later(clock),
    );
    const state = await stateOf(saleId);
    const count = await api.db.$count(shipments, eq(shipments.saleId, saleId));
    const sent = answers.slice(0, 2).toSorted();
    expect([state, count, sent]).toEqual(
      answers.includes('201')
        ? ['shipped/paid', 1, ['200', '201']]
        : ['refunded/refund_pending', 0, ['409 sale_over', '409 sale_over']],
    );
    return state;
  });
  expect(ends).toEqual(['refunded/refund_pending', 'shipped/paid']);
});

it('a card is sent, or sold at the table: never both', async () => {
  const ends = await play(2, async () => {
    const { owner, saleId } = await deals.addDeal('sold');
    const parcel = { carrier: 'ups', trackingNumber: NUMBER };
    const answers = await race(
      () => deals.post(owner, `/sales/${saleId}/shipment`, parcel),
      later(() => step(saleId, 'sold_at_booth')),
    );
    const { sale, item } = await deals.stateOf(saleId);
    expect([sale, item]).toEqual(
      answers[0] === '201' ? ['shipped/paid', 'shipped'] : ['refunded/refund_pending', 'completed'],
    );
    return sale;
  });
  expect(ends).toEqual(['refunded/refund_pending', 'shipped/paid']);
});

it('both rate at the same moment, and both ratings show at once', async () => {
  const ends = await play(1, async () => {
    const { buyer, owner, staff, saleId } = await deals.addDeal('delivered', { dueIn: -1 });
    await clock();
    const rate = (who: Person, stars: number) => () =>
      deals.post(who, `/sales/${saleId}/rating`, { stars });
    const answers = await race(rate(buyer, 5), rate(owner, 4), rate(staff, 3));
    expect(answers.toSorted()).toEqual(['201', '201', '409 already_rated']);
    const isShown = and(eq(ratings.saleId, saleId), lte(ratings.visibleAt, sql`now()`));
    expect(await api.db.$count(ratings, isShown)).toBe(2);
    return 'both';
  });
  expect(ends).toEqual(['both']);
});

it('a card cannot be there and lost at the same time', async () => {
  const ends = await play(2, async () => {
    const long = { shippedAgo: 8 * 24 * 60, dueIn: -1 };
    const { buyer, saleId } = await deals.addDeal('shipped', long);
    const answers = await race(
      () => deals.post(buyer, `/sales/${saleId}/received`),
      () =>
        deals.post(buyer, `/sales/${saleId}/dispute`, { reason: 'not_received', note: 'Nothing' }),
      clock,
    );
    const { state, dispute, shipment } = await deals.look(buyer, saleId);
    // The clock only assumes it, so then it can still be lost.
    expect([answers[1], state, dispute?.['reason']]).toEqual(
      shipment?.['deliveredBy'] === 'receiver'
        ? ['409 already_received', 'delivered', undefined]
        : ['201', 'disputed', 'not_received'],
    );
    expect(['200', '409 dispute_open']).toContain(answers[0]);
    return state;
  });
  expect(ends).toEqual(['delivered', 'disputed']);
});

it('the bank takes the money while an admin decides, and nobody else gets it too', async () => {
  const { provider, testCards } = api.payments;
  const { customerRef } = await provider.createCustomer({ userId: 'someone' });
  const ends = await play(2, async () => {
    const { saleId, disputeId } = await deals.addDisputed({ status: 'admin' });
    const { paymentRef } = await provider.createPayment({
      key: `${saleId}:create`,
      saleId,
      customerRef,
      amountCents: 10_000,
    });
    await provider.confirmPayment({
      key: `${saleId}:confirm`,
      paymentRef,
      cardRef: testCards.works,
    });
    await api.db
      .update(moneyMoves)
      .set({ providerRef: paymentRef })
      .where(eq(moneyMoves.saleId, saleId));
    const ref = api.payments.openChargeback(paymentRef, { status: 'lost' });
    const deps = { pool, jobs, payments: provider, reportError };
    const copy = () => copyChargeback(deps, ref).then(() => 'copied');
    const decision = Math.random() < 0.5 ? 'refund' : 'complete';
    const [answer = ''] = await race(
      () =>
        deals.post(admins[0] as Person, `/admin/disputes/${disputeId}/decision`, {
          decision,
          note: 'x',
        }),
      later(copy),
      copy,
    );
    const state = await deals.stateOf(saleId);
    expect(state).toMatchObject({ sale: 'refunded/refunded', item: 'refunded' });
    expect(state.dispute?.[0]).toBe('closed');
    return answer;
  });
  expect(ends).toEqual(['200', '409 already_decided']);
});

it('the seller refunds, the buyer withdraws and the time ends: one of them counts', async () => {
  const ends = await play(2, async () => {
    const deal = await deals.addDisputed({ status: 'return', answer: 'return' }, { dueIn: -1 });
    const { buyer, owner, saleId, disputeId } = deal;
    await race(
      () => deals.post(owner, `/disputes/${disputeId}/answer`, { answer: 'refund' }),
      () => deals.post(buyer, `/disputes/${disputeId}/withdraw`),
      () =>
        deals.post(buyer, `/sales/${saleId}/shipment`, { carrier: 'ups', trackingNumber: NUMBER }),
      clock,
    );
    await clock();
    return stateOf(saleId);
  });
  expect(ends).toEqual(['completed/payout_pending', 'refunded/refund_pending']);
});

it('a card that is back, contested or given up by the clock ends in one way', async () => {
  const ends = await play(2, async () => {
    const deal = await deals.addDisputed({ status: 'returning', answer: 'return' }, { dueIn: -1 });
    const { buyer, owner, staff, saleId, disputeId } = deal;
    await race(
      () => deals.post(owner, `/sales/${saleId}/received`),
      () =>
        deals.post(staff, `/disputes/${disputeId}/answer`, { answer: 'contest', note: 'Empty' }),
      () => deals.post(buyer, `/disputes/${disputeId}/withdraw`),
      clock,
    );
    return stateOf(saleId);
  });
  expect(ends).toEqual(['disputed/paid', 'refunded/refund_pending']);
});

it('two people who correct a number at once leave one parcel', async () => {
  const ends = await play(1, async () => {
    const { owner, staff, saleId } = await deals.addDeal('shipped');
    const send = (who: Person, trackingNumber: string) => () =>
      deals.post(who, `/sales/${saleId}/shipment`, { carrier: 'ups', trackingNumber });
    const answers = await race(
      send(owner, '1Z410E7W0392751591'),
      send(staff, '1Z879E930346834440'),
      send(staff, '1Z879E930346834440'),
    );
    expect(answers.every((answer) => answer === '201' || answer === '200')).toBe(true);
    const present = and(eq(shipments.saleId, saleId), isNull(shipments.replacedAt));
    expect(await api.db.$count(shipments, present)).toBe(1);
    return 'one';
  });
  expect(ends).toEqual(['one']);
});
