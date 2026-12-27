import { readFile } from 'node:fs/promises';

import { disputeEvidence, sales, sellerAccounts, webhookEvents } from '@app/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { psa } from './market-scene.ts';
import { marketTools, type MarketTools, type Shop, type Somebody } from './market-tools.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// Payments are switched off while people are in the middle of deals. With the key everything that has begun runs to its
// end, and nothing new begins. Without the key nothing goes wrong either, and people can end by hand what waits.
// Everything goes through the routes. Only Stripe, Supabase and the clock are stand-ins.

let api: TestApi;
let worker: QuickWorker;
let tools: MarketTools;
let shop: Shop;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startQuickWorker(api);
  tools = marketTools(api, worker);
  shop = await tools.addShop();
  await tools.settle();
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

const PRICE = 40_000;
/** 4% of the price, as the seller has the free plan. */
const FEE = 1_600;
let year = 1950;
const newCard = () => ({
  card: {
    sport: 'baseball',
    brand: 'Topps',
    year: String((year += 1)),
    setName: 'Set',
    cardNumber: '1',
    player: 'Mike Trout',
  },
});

async function codeOf(request: ReturnType<MarketTools['send']>): Promise<string | number> {
  const answer = await request;
  if (answer.statusCode < 300) return answer.statusCode;
  return answer.json<{ error: { code: string } }>().error.code;
}
const offer = (buyer: Somebody) => ({
  channel: 'online',
  amountCents: PRICE,
  paymentMethodId: buyer.cardRef,
});

async function makeOffer(card: Parameters<MarketTools['addBuyer']>[1] = 'works') {
  const buyer = await tools.addBuyer(false, card);
  const { itemId } = await tools.addCopy(shop, newCard());
  const path = `/items/${itemId}/offers`;
  const { id } = await tools.must<{ id: string }>(buyer, 'POST', path, offer(buyer));
  return { buyer, itemId, offerId: id };
}
/** An online offer that the seller has accepted. */
async function sell(card?: Parameters<MarketTools['addBuyer']>[1]) {
  const { buyer, itemId, offerId } = await makeOffer(card);
  const path = `/offers/${offerId}/accept`;
  const { sale } = await tools.must<{ sale: { id: string } }>(shop.owner, 'POST', path);
  const step = (who: Person, what: string, body?: Record<string, unknown>) =>
    tools.must<Record<string, unknown>>(who, 'POST', `/sales/${sale.id}/${what}`, body);
  return {
    buyer,
    itemId,
    saleId: sale.id,
    ship: () =>
      step(shop.owner, 'shipment', { carrier: 'ups', trackingNumber: '1Z5R89390357567127' }),
    receive: () => step(buyer, 'received'),
    cancel: (who: Person) => step(who, 'cancel'),
    step,
    /** Where it is, as the seller sees it, and its item. */
    look: async () => {
      const { state, paymentState } = await tools.must<{ state: string; paymentState: string }>(
        shop.owner,
        'GET',
        `/sales/${sale.id}`,
      );
      const { saleState } = await tools.must<{ saleState: string }>(
        shop.owner,
        'GET',
        `/items/${itemId}`,
      );
      return `${state}/${paymentState}, item ${saleState}`;
    },
  };
}
/** The time that a sale waits for is over. */
async function passTime(saleId: string): Promise<void> {
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, saleId));
  await worker.run('sales.advance', {});
}

/** What docs/RUNBOOK.md says that has to be 0 before the key may go. */
async function countWhatWaits() {
  const page = await readFile(new URL('../docs/RUNBOOK.md', import.meta.url), 'utf8');
  const query = /The key may only go when.*?```sql\n(.*?)```/s.exec(page)?.[1];
  const [counts] = await api.database.query(query ?? 'The RUNBOOK has no such query');
  return Object.values(counts ?? {}).map(Number);
}

it('with the key everything that has begun runs to its end, and nothing new begins', async () => {
  const { must, send, settle } = tools;
  const [paid, disputed, regretted, unpaid] = [
    await sell(),
    await sell(),
    await sell(),
    await sell('declined'),
  ];
  const [open, answered] = [await makeOffer(), await makeOffer()];
  const counter = { amountCents: PRICE + 1_000 };
  const { id: counterId } = await must<{ id: string }>(
    shop.owner,
    'POST',
    `/offers/${answered.offerId}/counter`,
    counter,
  );
  const bidder = await tools.addBuyer();
  const slab = await tools.addCopy(shop, newCard(), { grade: '10' });
  const bid = { cardId: slab.cardId, ...psa('10'), amountCents: 30_000, isAnonymous: true };
  const bidId = await tools.mustBid(bidder, bid);
  const planned = await tools.addShop();
  await must(planned.owner, 'POST', '/subscriptions', { plan: 'seller' });
  const [page] = await api.database.query(
    'select provider_checkout_id as ref from app.subscriptions',
  );
  await settle();
  api.payments.isOn = false;
  expect(await countWhatWaits()).toEqual([4, 1, 1, 0]); // sales, one that is not paid yet, a plan, and no bank

  await api.payments.payCheckout(String(page?.['ref'])); // it was open on their phone
  await settle();
  type Plan = { plan: string; subscription: { endsAt: string | null } };
  const { plan, subscription } = await must<Plan>(planned.owner, 'POST', '/subscriptions/cancel');
  expect([plan, subscription.endsAt]).toEqual(['seller', expect.any(String)]);
  await must(planned.owner, 'POST', '/subscriptions/portal');
  await must(planned.owner, 'POST', '/seller/onboarding');

  await paid.ship();
  await paid.receive();
  await passTime(paid.saleId);

  await disputed.ship();
  await disputed.receive();
  const photo = { saleId: disputed.saleId, userId: disputed.buyer.id, side: 'buyer' } as const;
  await api.db.insert(disputeEvidence).values({ ...photo, status: 'ready' });
  const problem = { reason: 'fake', note: 'The label is wrong' };
  const { dispute } = await disputed.step(disputed.buyer, 'dispute', problem);
  const { id: disputeId } = dispute as { id: string };
  const contest = { answer: 'contest', note: 'It is real' };
  await must(shop.owner, 'POST', `/disputes/${disputeId}/answer`, contest);
  const decision = { decision: 'refund', note: 'It is a fake' };
  await must(await tools.addAdmin(), 'POST', `/admin/disputes/${disputeId}/decision`, decision);

  await regretted.cancel(shop.owner);

  expect(await unpaid.look()).toBe('reserved/failed, item reserved');
  await unpaid.step(unpaid.buyer, 'pay');
  const payment = api.payments.payments().find((one) => one.saleId === unpaid.saleId);
  await api.payments.finishAsBuyer(payment?.ref ?? '');
  await settle();

  expect([
    await paid.look(),
    await disputed.look(),
    await regretted.look(),
    await unpaid.look(),
  ]).toEqual([
    'completed/paid_out, item completed',
    'refunded/refunded, item refunded',
    'refunded/refunded, item available',
    'sold/paid, item sold',
  ]);
  const { buyers, sellers } = api.payments.money();
  const sum = (amounts: Record<string, number>) =>
    Object.values(amounts).reduce((total, cents) => total + cents, 0);
  // Two purchases and a plan were paid. One seller has their share, and we still hold the other one.
  expect([sum(buyers), sum(sellers)]).toEqual([2 * PRICE + 3_000, PRICE - FEE]);

  const { buyer, itemId, offerId } = open;
  const { itemId: another } = await tools.addCopy(planned, newCard(), { visibility: 'private' });
  const refused = [
    send(buyer, 'POST', '/me/payment-methods'),
    send(bidder, 'POST', '/bids', { ...bid, paymentMethodId: bidder.cardRef }),
    send(shop.owner, 'POST', `/bids/${bidId}/accept`, { itemId: slab.itemId }),
    send(bidder, 'POST', `/items/${itemId}/offers`, offer(bidder)),
    send(shop.owner, 'POST', `/offers/${offerId}/accept`),
    send(shop.owner, 'POST', `/offers/${offerId}/counter`, counter),
    send(answered.buyer, 'POST', `/offers/${counterId}/accept`),
    send(answered.buyer, 'POST', `/offers/${counterId}/counter`, { amountCents: PRICE }),
    send(planned.owner, 'POST', '/subscriptions', { plan: 'team' }),
    send(planned.owner, 'PATCH', `/items/${another}`, { version: 1, visibility: 'live' }),
  ];
  expect(await Promise.all(refused.map(codeOf))).toEqual(refused.map(() => 'payments_off'));
  // What is open ends by itself, or before that when somebody wants it.
  await must(buyer, 'POST', `/offers/${offerId}/withdraw`);
  await must(bidder, 'POST', `/bids/${bidId}/withdraw`);
  await api.database.query(`update app.offers set expires_at = now() where id = $1`, [counterId]);
  await worker.run('deals.expire', {});
  expect(await must(answered.buyer, 'GET', `/offers/${counterId}`)).toMatchObject({
    status: 'expired',
  });

  await unpaid.ship();
  await unpaid.receive();
  await passTime(unpaid.saleId);
  const [row] = await api.database.query(
    'select provider_subscription_id as ref from app.subscriptions',
  );
  api.payments.endPeriod(String(row?.['ref']));
  await settle();
  expect(await unpaid.look()).toBe('completed/paid_out, item completed');
  expect(await countWhatWaits()).toEqual([0, 0, 0, 0]);
  expect(api.reportError).not.toHaveBeenCalled();
});

it('without a key nothing fails, people end what waits, and with a new key the rest goes on', async () => {
  api.payments.isOn = true;
  const [sent, regretted, late] = [await sell(), await sell(), await sell()];
  const [paidByHand, taken] = [await sell(), await sell()];
  await tools.settle();
  const [unasked, given] = [await sell(), await sell()]; // the job of their charge still waits
  api.payments.isOn = false;
  api.payments.canAsk = false;

  const paymentOf = ({ saleId }: typeof sent) =>
    api.payments.payments().find((payment) => payment.saleId === saleId);
  api.payments.openChargeback(paymentOf(taken)?.ref ?? ''); // and no webhook can tell us
  for (const sale of [sent, paidByHand, taken]) {
    await sale.ship();
    await sale.receive();
    await passTime(sale.saleId);
  }
  await regretted.cancel(shop.owner);
  await passTime(late.saleId); // never sent
  await passTime(unasked.saleId); // only Stripe could say whether it is paid
  await given.cancel(given.buyer);
  /** Everything that the worker does for money by itself. */
  const work = async () => {
    await api.database.query(`update app.money_moves set updated_at = now() - interval '1 hour'`);
    await worker.run('payments.check', {});
    await worker.runAll();
  };
  const [seller] = await api.db
    .select({ objectRef: sellerAccounts.providerAccountId })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, shop.sellerId));
  // Stripe had told us something, and nobody has looked at it yet.
  const event = {
    provider: 'stripe',
    eventId: 'evt_1',
    type: 'x',
    about: 'seller_account',
  } as const;
  const [kept] = await api.db
    .insert(webhookEvents)
    .values({ ...event, objectRef: seller?.objectRef ?? '' })
    .returning();
  await worker.run('provider.event', { eventId: kept?.id ?? '' });
  await worker.run('sellers.sync', { sellerId: shop.sellerId, what: 'payouts' });
  await worker.run('sellers.sync', { sellerId: shop.sellerId, what: 'plan' });
  await work();
  await work();
  const all = [sent, paidByHand, taken, regretted, late, unasked, given];
  const look = () => Promise.all(all.map((sale) => sale.look()));
  expect(await look()).toEqual([
    'completed/payout_pending, item completed',
    'completed/payout_pending, item completed',
    'completed/payout_pending, item completed',
    'refunded/refund_pending, item available',
    'refunded/refund_pending, item available',
    'reserved/processing, item reserved',
    'cancelled/cancelled, item available', // nobody had asked Stripe for it yet
  ]);
  await unasked.cancel(shop.owner);
  await work();
  expect(await unasked.look()).toBe('cancelled/cancelled, item available');

  api.payments.canAsk = true;
  const accountRef = seller?.objectRef ?? '';
  const sellerHas = () => api.payments.money().sellers[accountRef] ?? 0;
  const before = sellerHas();
  // A person does it with the command in docs/RUNBOOK.md, which names the sale.
  await api.payments.provider.transfer({
    key: 'by hand',
    saleId: paidByHand.saleId,
    accountRef,
    chargeRef: paymentOf(paidByHand)?.chargeRef ?? '',
    amountCents: PRICE - FEE,
  });
  await work();
  await tools.settle();
  expect(sellerHas() - before).toBe(2 * (PRICE - FEE));
  expect(await look()).toEqual([
    'completed/paid_out, item completed',
    'completed/paid_out, item completed',
    'completed/payout_pending, item completed',
    'refunded/refunded, item available',
    'refunded/refunded, item available',
    'cancelled/cancelled, item available',
    'cancelled/cancelled, item available',
  ]);
  expect(api.reportError).not.toHaveBeenCalled();
});
