import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  chargebacks,
  items,
  lockSale,
  moneyMoves,
  moveSale,
  sales,
  sellerAccounts,
  withTransaction,
} from '@app/db';
import type { SaleChange } from '@app/domain';
import { type Chargeback, ProviderUnavailableError } from '@app/providers';
import type { FakeCard } from '@app/providers/testing';
import { and, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import type { OfferView } from '../src/deal-views.ts';
import { createSteps, giveCard, type Steps } from './purchase-scene.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
let steps: Steps;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api, 12);
});
afterAll(async () => {
  await steps.close();
  await api.close();
});

/** In each of the two runs. */
const SALES = 150;
const MOST_ROUNDS = 12;
const LIVES_AT_ONCE = 12;
const WORKERS = 6;

/** A price, and what the buyer pays for shipping. */
const TERMS = [
  [500, 0],
  [4_000, 500],
  [500_000, 0],
  [500_000, 1_200],
] as const;
const CARDS: FakeCard[] = ['works', 'works', 'works', 'declined', 'needsBuyer', 'pending'];

interface Seller {
  owner: Person;
  sellerId: string;
  accountRef: string;
}
interface Buyer {
  person: Person;
  cards: string[];
}

/**
 * Many people buy, pay, cancel and sell at the booth at once, through the real routes and the real tables, while
 * the payment provider loses answers and its events come never, late, often and in any order. What belongs to
 * other parts, such as sending a card and the cases at the bank, goes through the same moveSale() as there. In
 * the end what the provider says about each sale has to be what we say.
 */
async function simulate(eventsArrive: boolean) {
  const { payments, db } = api;
  const { pool, jobs } = steps.deps;
  const { provider, random } = payments;
  const pick = <T>(list: readonly T[]): T => {
    const one = list[Math.floor(random() * list.length)];
    if (one === undefined) throw new Error('Nothing to pick from');
    return one;
  };
  const unexpected: unknown[] = [];
  const done = new Map<string, number>();
  const note = (what: string) => done.set(what, (done.get(what) ?? 0) + 1);

  payments.chance = { notSent: 0, answerLost: 0, slowMs: 0 };
  const sellers: Seller[] = [];
  for (let count = 0; count < 3; count += 1) {
    const owner = await api.addPerson({}, { verificationLevel: 2 });
    const account = { email: 'seller@example.com', handle: owner.handle };
    const { accountRef } = await provider.createSellerAccount({ sellerId: owner.id, ...account });
    payments.changeSeller(accountRef, { enabled: true, need: null });
    const values = { providerAccountId: accountRef, payoutsEnabled: true };
    sellers.push({ owner, sellerId: await api.addSeller(owner, values), accountRef });
  }
  const buyers: Buyer[] = [];
  for (let count = 0; count < 8; count += 1) {
    const person = await api.addPerson();
    const cards: string[] = [];
    for (const card of CARDS) cards.push(await giveCard(api, person, card));
    buyers.push({ person, cards });
  }
  payments.chance = { notSent: 0.05, answerLost: 0.1, slowMs: 3 };

  /** A phone tries again while the provider is away. undefined = refused. */
  async function send<T>(who: Person, path: string, body?: Record<string, unknown>) {
    for (;;) {
      const response = await api.call(who, 'POST', `/v1${path}`, body);
      const what = path.replaceAll(/[0-9a-f-]{36}/g, ':id');
      if (response.statusCode === 503) continue;
      if (response.statusCode >= 500) unexpected.push(response.body);
      const { error } = response.json<{ error?: { code: string } }>();
      note(`${what} ${error?.code ?? 'done'}`);
      return error === undefined ? response.json<T>() : undefined;
    }
  }
  const enqueue = (saleId: string) =>
    withTransaction(pool, (tx) => jobs.send(tx, 'payments.step', { saleId }));
  const move = (saleId: string, change: SaleChange) =>
    withTransaction(pool, async (tx) => {
      const locked = await lockSale(tx, saleId);
      const moved = locked && (await moveSale(tx, jobs, { ...locked, change, actorId: null }));
      if (moved !== undefined) note(change);
    });

  /** What another part does with a case at the bank. */
  async function copyCase({ ref, paymentRef, status, isRefundable, amountCents }: Chargeback) {
    const [charge] = await db
      .select()
      .from(moneyMoves)
      .where(eq(moneyMoves.providerRef, paymentRef ?? ''));
    if (charge === undefined) return;
    const { saleId } = charge;
    await withTransaction(pool, async (tx) => {
      const locked = await lockSale(tx, saleId);
      if (locked === undefined) return;
      await tx
        .insert(chargebacks)
        .values({ saleId, providerRef: ref, status, isRefundable, amountCents, reason: 'other' })
        .onConflictDoUpdate({
          target: chargebacks.providerRef,
          set: { status, isRefundable },
          setWhere: sql`${chargebacks.status} <> 'lost'`,
        });
      if (status === 'lost') {
        await moveSale(tx, jobs, { ...locked, change: 'money_went_back', actorId: null });
      }
      await jobs.send(tx, 'payments.step', { saleId });
    });
  }
  /** What another part does with an event: it only says what to look at. */
  async function receive(event: ReturnType<typeof provider.readEvent>): Promise<void> {
    if (event?.about === 'payment') {
      const { saleId } = await provider.readPayment(event.ref);
      if (saleId !== null) await enqueue(saleId);
    }
    if (event?.about === 'chargeback') await copyCase(await provider.readChargeback(event.ref));
  }

  /** What the clock does, each minute. A dispute that nobody answers ends for the buyer here. */
  async function advance(): Promise<void> {
    const due = await db
      .select()
      .from(sales)
      .where(sql`${sales.dueAt} <= now()`);
    for (const { id, state } of due) {
      if (state === 'reserved') await enqueue(id);
      if (state === 'sold') await move(id, 'not_shipped');
      if (state === 'shipped') await move(id, 'delivered');
      if (state === 'delivered') {
        // Worst when the bank takes the money before we know whether the seller has it.
        if (random() < 0.5) payments.disturbNext('transfer', 'answer_lost');
        await move(id, 'inspection_over');
      }
      if (state === 'disputed') await move(id, 'dispute_refunded');
    }
  }

  let isOver = false;
  const workers = Array.from({ length: WORKERS }, async () => {
    while (!isOver) {
      // A job can also give up. Then only a check or an event brings the sale back.
      const how = { times: random() < 0.3 ? 2 : 1, isLastTry: random() < 0.4 };
      if (!(await steps.work(how))) await sleep(20);
    }
  });
  async function finishJobs(): Promise<void> {
    while ((await steps.countJobs()) > 0) await sleep(20);
  }

  const made: string[] = [];
  async function buyOne(seller: Seller, buyer: Buyer, itemId: string): Promise<string | undefined> {
    const [amountCents, shippingCents] = pick(TERMS);
    const shipping = shippingCents === 0 ? {} : { shippingPaidBy: 'buyer', shippingCents };
    const terms = { amountCents, ...shipping };
    const card = { paymentMethodId: pick(buyer.cards) };
    const offer = await send<OfferView>(buyer.person, `/items/${itemId}/offers`, {
      channel: 'online',
      clientId: randomUUID(),
      ...terms,
      ...card,
    });
    if (offer === undefined) return undefined;
    if (random() < 0.7) {
      return (await send<OfferView>(seller.owner, `/offers/${offer.id}/accept`))?.sale?.id;
    }
    const counter = await send<OfferView>(seller.owner, `/offers/${offer.id}/counter`, terms);
    const accept = `/offers/${counter?.id}/accept`;
    return (await send<OfferView>(buyer.person, accept, random() < 0.5 ? card : {}))?.sale?.id;
  }

  /** The case at the bank of each sale that has one. null = the bank has decided, for good. */
  const cases = new Map<string, string | null>();
  /** What someone has given back by hand, and did not come back yet. */
  const byHand = new Map<string, string>();
  /** Something happens to a sale. Several at once see the same state, and only one of them can be right. */
  async function happen(saleId: string, itemId: string, seller: Seller, buyer: Buyer) {
    const [sale] = await db.select().from(sales).where(eq(sales.id, saleId));
    const isUnpaid = sale?.state === 'reserved';
    const payment = payments.payments().find((one) => one.saleId === saleId);
    const isPaid = payment?.status === 'paid' && payment.refundedCents === 0;
    const pay = async () => {
      const path = `/sales/${saleId}/pay`;
      const answer = await send<{ clientSecret: string | null }>(buyer.person, path);
      const paymentRef = answer?.clientSecret?.replace('_secret', '');
      if (paymentRef === undefined) return;
      await payments.finishAsBuyer(paymentRef, pick(['works', 'needsBuyer', 'declined']));
      note('the buyer has tried');
      if (random() < 0.5) await send(buyer.person, path);
    };
    const sell = (cancelsOnlineSale: boolean) =>
      send(seller.owner, `/items/${itemId}/mark-sold`, {
        clientId: randomUUID(),
        priceCents: 100,
        showId: null,
        cancelsOnlineSale,
      });
    const all: [weight: number, () => unknown][] = [
      [isUnpaid ? 6 : 0.1, pay],
      [0.3, () => send(buyer.person, `/sales/${saleId}/cancel`)],
      [0.5, () => send(seller.owner, `/sales/${saleId}/cancel`)],
      [0.2, () => sell(false)],
      [0.3, () => sell(true)],
      [isUnpaid ? 0 : 5, () => move(saleId, 'shipped')],
      [isUnpaid ? 0 : 3, () => move(saleId, 'delivered')],
      [isUnpaid ? 0 : 1, () => move(saleId, 'dispute_opened')],
      [isUnpaid ? 0 : 0.5, () => move(saleId, 'dispute_rejected')],
      [
        isUnpaid ? 1 : 3,
        () =>
          db
            .update(sales)
            .set({ dueAt: new Date(0) })
            .where(isWaiting(saleId)),
      ],
      [
        payment?.status === 'pending' ? 3 : 0,
        () => {
          const now = payments.payments().find((one) => one.saleId === saleId);
          if (now?.status !== 'pending') return;
          payments.bankAnswers(now.ref, pick(['works', 'declined']));
          note('the bank answers');
        },
      ],
      [
        isPaid && !cases.has(saleId) ? 2 : 0,
        () => {
          const isRefundable = random() < 0.4;
          cases.set(saleId, payments.openChargeback(payment?.ref ?? '', { isRefundable }));
          note('the buyer asks their bank');
        },
      ],
      [
        isPaid && cases.get(saleId) ? 2 : 0,
        () => {
          const ref = cases.get(saleId);
          if (!ref) return;
          cases.set(saleId, null);
          payments.changeChargeback(ref, { status: pick(['won', 'lost']) });
          note('the bank decides');
        },
      ],
      [
        isPaid && !cases.has(saleId) ? 0.4 : 0,
        () => {
          byHand.set(saleId, payments.refundByHand(payment?.ref ?? ''));
          note('someone gives it back by hand');
        },
      ],
    ];
    let place = random() * all.reduce((sum, [weight]) => sum + weight, 0);
    await all.find(([weight]) => (place -= weight) < 0)?.[1]();
  }
  const isWaiting = (saleId: string) => and(eq(sales.id, saleId), isNotNull(sales.dueAt));

  async function live(): Promise<void> {
    const seller = pick(sellers);
    const buyer = pick(buyers);
    const itemId = await api.addItem(seller.sellerId, { visibility: 'live', ships: true });
    for (let again = 0; again < 2; again += 1) {
      // It can have come back private.
      await db.update(items).set({ visibility: 'live' }).where(eq(items.id, itemId));
      const saleId = await buyOne(seller, buyer, itemId);
      if (saleId === undefined) return;
      made.push(saleId);
      for (let round = 0; round < 5; round += 1) {
        await sleep(random() * 12);
        const atOnce = Array.from({ length: pick([1, 1, 3]) }, () =>
          happen(saleId, itemId, seller, buyer),
        );
        await Promise.all(atOnce);
      }
    }
  }

  const deliveries: Promise<unknown>[] = [];
  const background = async (everyMs: number, run: () => Promise<void>) => {
    while (!isOver) {
      await run();
      await sleep(everyMs);
    }
  };
  const loops = [
    background(40, advance),
    background(15, async () => {
      for (const { body, signature } of payments.takeEvents()) {
        const event = provider.readEvent(body, signature);
        for (let copies = eventsArrive ? pick([0, 1, 2, 3]) : 0; copies > 0; copies -= 1) {
          const arrival = sleep(random() * 80).then(() => receive(event));
          // One that fails would come again. Here it is lost, because the checks have to find it anyway.
          deliveries.push(
            arrival.catch((error: unknown) => {
              if (!(error instanceof ProviderUnavailableError)) unexpected.push(error);
            }),
          );
        }
      }
    }),
    background(60, async () => {
      const { sellerId, accountRef } = pick(sellers);
      const payoutsEnabled = random() < 0.6;
      const need = payoutsEnabled ? null : 'details';
      payments.changeSeller(accountRef, { enabled: payoutsEnabled, need });
      const isThis = eq(sellerAccounts.id, sellerId);
      if (random() < 0.8) await db.update(sellerAccounts).set({ payoutsEnabled }).where(isThis);
      if (random() < 0.3) payments.emptyBalance(accountRef);
      else payments.refillBalance(accountRef);
    }),
  ];
  const lives = Array.from({ length: LIVES_AT_ONCE }, async () => {
    while (made.length < SALES) await live();
  });
  await Promise.all(lives);

  // Everybody is gone. Only the clock and the checks are left, until nothing is open any more.
  payments.chance = { notSent: 0.01, answerLost: 0.03, slowMs: 1 };
  const isOpen = inArray(moneyMoves.status, ['waiting', 'sending']);
  // The sales first: one that ends between the two questions has its payout by the second one. The other way round
  // nothing seemed to be open while five payouts had just begun.
  const isDone = async () =>
    (await db.$count(sales, isNotNull(sales.dueAt))) + (await db.$count(moneyMoves, isOpen)) === 0;
  async function goThroughADay(): Promise<void> {
    await finishJobs();
    await letADayPass();
    for (const { saleId } of await db.select().from(moneyMoves).where(isOpen))
      await enqueue(saleId);
    await finishJobs();
  }
  let rounds = 0;
  do {
    rounds += 1;
    await goThroughADay();
  } while (rounds < MOST_ROUNDS && !(await isDone()));
  // A refund that came back while the answers were lost leaves nothing open here. The worker looks again each
  // hour, so give it a look that gets its answers, and another one for what that has set off.
  payments.chance = { notSent: 0, answerLost: 0, slowMs: 1 };
  for (let look = 0; look < 2; look += 1) await goThroughADay();

  /** More than a day later: sellers can be paid, banks have decided, and what no event told us is looked at. */
  async function letADayPass(): Promise<void> {
    for (const { sellerId, accountRef } of sellers) {
      payments.changeSeller(accountRef, { enabled: true, need: null });
      payments.refillBalance(accountRef);
      const isThis = eq(sellerAccounts.id, sellerId);
      await db.update(sellerAccounts).set({ payoutsEnabled: true }).where(isThis);
    }
    const longAgo = new Date(0);
    await db.update(sales).set({ dueAt: longAgo }).where(isNotNull(sales.dueAt));
    await db.update(moneyMoves).set({ updatedAt: longAgo }).where(isOpen);
    const refundedOf = (paymentRef: string | null) =>
      payments.payments().find(({ ref }) => ref === paymentRef)?.refundedCents ?? 0;
    for (const { ref, status } of payments.payments()) {
      if (status === 'pending') payments.bankAnswers(ref, 'works');
    }
    try {
      for (const { ref, status, paymentRef } of await provider.listChargebacks(longAgo)) {
        // Our refund can have ended it since this answer was made.
        if (status !== 'open' || refundedOf(paymentRef) > 0) continue;
        payments.changeChargeback(ref, { status: pick(['won', 'lost']) });
      }
      for (const one of await provider.listChargebacks(longAgo)) await copyCase(one);
      // Only one that has ended a sale. Ours counts another as its own, and that would be for a person.
      const ended = and(
        inArray(sales.id, [...byHand.keys()]),
        eq(sales.endedBecause, 'money_went_back'),
      );
      for (const { id } of await db.select().from(sales).where(ended)) {
        payments.finishRefund(byHand.get(id) ?? '', 'failed');
        byHand.delete(id);
        note('and it comes back');
      }
      const backs = await provider.listRefunds(longAgo);
      for (const { ref, status } of backs) if (status === 'pending') finishRefund(ref);
      const paymentRefs = backs.map(({ paymentRef }) => paymentRef);
      const failed = backs.filter(({ status }) => status === 'failed');
      const failedRefs = failed.map(({ paymentRef }) => paymentRef);
      const unseen = await db
        .select({ id: sales.id })
        .from(sales)
        .innerJoin(moneyMoves, eq(moneyMoves.saleId, sales.id))
        .where(
          and(
            inArray(moneyMoves.providerRef, paymentRefs),
            or(ne(sales.paymentState, 'refunded'), inArray(moneyMoves.providerRef, failedRefs)),
          ),
        );
      for (const { id } of unseen) await enqueue(id);
    } catch (error) {
      if (!(error instanceof ProviderUnavailableError)) throw error; // on another day then
    }
  }
  /** It has waited for our balance, and Stripe does it as soon as there is enough. */
  function finishRefund(ref: string): void {
    try {
      payments.finishRefund(ref, 'done');
    } catch {
      note('our balance is still too low');
    }
  }

  isOver = true;
  await Promise.all([...workers, ...loops, ...deliveries]);
  const ofThem = inArray(moneyMoves.saleId, made);
  for (const { kind, status } of await db.select().from(moneyMoves).where(ofThem)) {
    note(`${kind} ${status}`);
  }
  note(`${rounds} rounds until nothing was open`);
  // Nothing here is for a person to settle.
  const reports = api.reportError.mock.calls.map(([error]) => error);
  const alarms = reports.filter((error) => !(error instanceof ProviderUnavailableError));
  return { made, done, unexpected: [...unexpected, ...steps.failures, ...alarms] };
}

/** Compares each sale with what the provider knows of it. */
async function findWrong(made: readonly string[]): Promise<string[]> {
  const { payments, db } = api;
  const wrong: string[] = [];
  const cases = await payments.provider.listChargebacks(new Date(0));
  const rows = await db
    .select({ sale: sales, item: items })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(inArray(sales.id, [...made]));
  for (const { sale, item } of rows) {
    const { state, paymentState, chargedCents, sellerCents } = sale;
    const no = (what: string) => wrong.push(`${what}: ${sale.id} ${state}/${paymentState}`);
    const all = payments.payments().filter((payment) => payment.saleId === sale.id);
    const paid = all.filter((payment) => payment.status === 'paid');
    if (paid.length > 1) no('charged twice');
    const lost = cases.filter(
      ({ paymentRef, status }) => status === 'lost' && all.some(({ ref }) => ref === paymentRef),
    );
    const buyerHasPaid =
      paid.reduce((sum, one) => sum + one.paidCents - one.refundedCents, 0) -
      lost.reduce((sum, one) => sum + one.amountCents, 0);
    const transfer = await payments.provider.findTransfer(sale.id);
    const sellerHas = (transfer?.amountCents ?? 0) - (transfer?.takenBackCents ?? 0);

    const isEnd = [
      'completed/paid_out',
      'refunded/refunded',
      'cancelled/cancelled',
      'cancelled/refunded',
    ];
    if (!isEnd.includes(`${state}/${paymentState}`)) no('not at an end');
    const isBought = state === 'completed';
    if (buyerHasPaid !== (isBought ? chargedCents : 0)) no(`the buyer has paid ${buyerHasPaid}`);
    if (sellerHas !== (isBought ? sellerCents : 0)) no(`the seller has ${sellerHas}`);

    const moves = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, sale.id));
    for (const { kind, status, providerRef } of moves) {
      if (!['done', 'cancelled'].includes(status)) no(`${kind} ${status}`);
      if (kind === 'transfer' && (status === 'done') !== (transfer !== undefined))
        no('unknown transfer');
      if (kind === 'charge' && (status === 'done') !== paid.length > 0) no('unknown charge');
      // One that was never charged can stay behind, when someone cancelled before its id was saved.
      if (kind !== 'charge') continue;
      for (const { ref, status: at } of all) {
        if (at !== 'paid' && at !== 'cancelled' && ref === providerRef) no('can still be paid');
      }
    }
    const ofItem = await db.select().from(sales).where(eq(sales.itemId, sale.itemId));
    const alive = ofItem.filter((one) => one.state !== 'refunded' && one.state !== 'cancelled');
    if (alive.length > 1) no('sold twice');
    const expected = alive[0] === undefined ? ['available', 'refunded'] : [alive[0].state];
    if (!expected.includes(item.saleState)) no(`the item is ${item.saleState}`);
  }
  return wrong;
}

it.each([{ eventsArrive: true }, { eventsArrive: false }])(
  'the money at the provider is what we say, for every sale (events: $eventsArrive)',
  { timeout: 240_000 },
  async ({ eventsArrive }) => {
    const { made, done, unexpected } = await simulate(eventsArrive);
    if (process.env['SHOW_SIMULATION'] !== undefined) {
      process.stdout.write(`${JSON.stringify(Object.fromEntries(done), null, 1)}\n`);
    }
    expect(made.length).toBeGreaterThanOrEqual(SALES);
    const { seed } = api.payments;
    const wrong = await findWrong(made);
    expect({ seed, unexpected, wrong }).toEqual({ seed, unexpected: [], wrong: [] });
    // It only proves something when all of this has really happened.
    const happened = ['transfer done', 'refund done', 'charge cancelled', 'the buyer has tried'];
    expect([...done.keys()]).toEqual(expect.arrayContaining(happened));
  },
);
