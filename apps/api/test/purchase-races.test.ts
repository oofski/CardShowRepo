import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { items, offers, reservations, sales } from '@app/db';
import { createLogger } from '@app/observability';
import { createSupabaseAuth } from '@app/providers';
import type { FakeCard } from '@app/providers/testing';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { buildApp } from '../src/app.ts';
import { createSteps, giveCard, type Steps } from './purchase-scene.ts';
import { LOCAL, type Person, startTestApi, type TestApi } from './test-api.ts';

const CONNECTIONS = 20;
const PRICE = 10_000;

let api: TestApi;
let steps: Steps;
let server: FastifyInstance;
let url: string;
let buyers: { person: Person; card: string }[];
/** The same API once more, over real HTTP and with more connections to the database. */
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  steps = createSteps(api, CONNECTIONS);
  server = await buildApp({
    ...LOCAL,
    ...steps.deps,
    logger: createLogger({ service: 'api', level: 'silent', rawErrorMessages: false }),
    isDatabaseReady: () => Promise.resolve(true),
    serveDocs: false,
    adminsNeedSecondFactor: false,
    auth: createSupabaseAuth({ url: api.auth.url, publishableKey: 'test' }),
    storage: api.photoStorage,
  });
  url = await server.listen({ host: '127.0.0.1', port: 0 });
  buyers = await Promise.all(
    Array.from({ length: 20 }, async () => {
      const person = await api.addPerson();
      return { person, card: await giveCard(api, person) };
    }),
  );
  api.payments.chance = { notSent: 0, answerLost: 0, slowMs: 6 };
}, 30_000);
afterAll(async () => {
  await server.close();
  await steps.close();
  await api.close();
});

interface Answer {
  /** Of a refusal. */
  code: string | number;
  body: { id?: string; sale?: { id: string } | null; clientSecret?: string | null };
}
async function send(who: Person, path: string, body?: Record<string, unknown>): Promise<Answer> {
  const response = await fetch(`${url}/v1${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${await api.auth.tokenFor(who)}`,
      ...(body && { 'content-type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const answer = (await response.json()) as Answer['body'] & { error?: { code: string } };
  return { code: answer.error?.code ?? response.status, body: answer };
}
const tally = (answers: Answer[]) => {
  const counts: Record<string, number> = {};
  for (const { code } of answers) counts[code] = (counts[code] ?? 0) + 1;
  return counts;
};
const chance = (first: () => Promise<unknown>, second: () => Promise<unknown>) => {
  // Each of them is a little ahead in half of the rounds.
  const later = (run: () => Promise<unknown>) => sleep(Math.random() * 25).then(run);
  return Math.random() < 0.5
    ? Promise.all([first(), later(second)])
    : Promise.all([later(first), second()]);
};

async function createShop() {
  const owner = await api.addPerson({}, { verificationLevel: 2 });
  const sellerId = await api.addSeller(owner);
  return { owner, sellerId };
}
const addItem = (sellerId: string) => api.addItem(sellerId, { visibility: 'live', ships: true });
const online = { channel: 'online', shippingPaidBy: 'seller', amountCents: PRICE } as const;

/** A sale that was accepted a moment ago. */
async function addSale(card: FakeCard = 'works') {
  const { owner, sellerId } = await createShop();
  const itemId = await addItem(sellerId);
  const buyer = await api.addPerson();
  const paymentMethodRef = await giveCard(api, buyer, card);
  const offerId = await api.addOffer(itemId, { ...online, buyerId: buyer.id, paymentMethodRef });
  const saleId = (await send(owner, `/offers/${offerId}/accept`)).body.sale?.id ?? '';
  return { owner, buyer, itemId, saleId };
}
const paymentsOf = (saleId: string) =>
  api.payments.payments().filter((payment) => payment.saleId === saleId);
/** What is left of all of it: the states, and what the buyer has paid and not got back. */
async function look(saleId: string) {
  const [found] = await api.db
    .select({ sale: sales, saleState: items.saleState })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(eq(sales.id, saleId));
  const payments = paymentsOf(saleId);
  expect(payments.length).toBeLessThanOrEqual(1);
  const kept = payments.reduce((sum, one) => sum + one.paidCents - one.refundedCents, 0);
  return `${found?.sale.state}/${found?.sale.paymentState}, item ${found?.saleState}, kept ${kept}`;
}
/** Until nothing is left to do for it. */
async function settle(saleId: string) {
  await steps.step(saleId);
  await steps.step(saleId);
  return look(saleId);
}
const count = (outcomes: string[]) =>
  Object.fromEntries(
    Map.groupBy(outcomes, String)
      .entries()
      .map(([key, all]) => [key, all.length]),
  );

const SOLD = 'sold/paid, item sold, kept 10000';

describe('20 accepts at once', () => {
  it('of 20 offers, by the seller and by buyers, make one sale and one charge', async () => {
    for (let round = 0; round < 4; round += 1) {
      const { owner, sellerId } = await createShop();
      const itemId = await addItem(sellerId);
      const requests = await Promise.all(
        buyers.map(async ({ person, card }, index) => {
          const mine = { ...online, buyerId: person.id };
          if (index % 2 === 0) {
            const id = await api.addOffer(itemId, { ...mine, paymentMethodRef: card });
            return () => send(owner, `/offers/${id}/accept`);
          }
          const parent = { paymentMethodRef: card, status: 'countered' } as const;
          const parentOfferId = await api.addOffer(itemId, { ...mine, ...parent });
          const counter = { madeBy: 'seller', sellerUserId: owner.id, parentOfferId } as const;
          const id = await api.addOffer(itemId, { ...mine, ...counter });
          return () => send(person, `/offers/${id}/accept`);
        }),
      );
      const answers = await Promise.all(requests.map((request) => request()));
      expect(tally(answers)).toEqual({ 200: 1, offer_closed: 19 });
      const made = await api.db.select().from(sales).where(eq(sales.itemId, itemId));
      expect(made).toHaveLength(1);
      const saleId = made[0]?.id ?? '';
      await Promise.all([1, 2, 3, 4].map(() => steps.step(saleId)));
      expect(await look(saleId)).toBe(SOLD);
      const accepted = and(eq(offers.itemId, itemId), eq(offers.status, 'accepted'));
      expect(await api.db.$count(offers, accepted)).toBe(1);
    }
  });

  it('of the same offer make one sale, one job and one charge', async () => {
    const { owner, sellerId } = await createShop();
    const itemId = await addItem(sellerId);
    const [buyer] = buyers;
    if (buyer === undefined) throw new Error('No buyer');
    const mine = { ...online, buyerId: buyer.person.id, paymentMethodRef: buyer.card };
    const offerId = await api.addOffer(itemId, mine);
    const accept = () => send(owner, `/offers/${offerId}/accept`);
    const answers = await Promise.all(Array.from({ length: 20 }, accept));
    expect(tally(answers)).toEqual({ 200: 20 });
    const saleIds = new Set(answers.map(({ body }) => body.sale?.id));
    expect(saleIds.size).toBe(1);
    const saleId = [...saleIds][0] ?? '';
    const isJob = `name = 'payments.step' and data ->> 'saleId' = $1`;
    const jobs = await api.database.query(`select from pgboss.job where ${isJob}`, [saleId]);
    expect(jobs).toHaveLength(1);
    expect(await settle(saleId)).toBe(SOLD);
  });
});

it('whoever pays in the last second has the card, or nothing was taken', async () => {
  const outcomes: string[] = [];
  for (let round = 0; round < 40; round += 1) {
    const { buyer, saleId } = await addSale('declined');
    await steps.step(saleId);
    await api.db
      .update(sales)
      .set({ dueAt: new Date(0) })
      .where(eq(sales.id, saleId));
    const path = `/sales/${saleId}/pay`;
    const clock = () => steps.step(saleId);
    const pay = async () => {
      const paymentRef = (await send(buyer, path)).body.clientSecret?.replace('_secret', '');
      if (paymentRef === undefined) return;
      await api.payments.finishAsBuyer(paymentRef);
      await send(buyer, path);
    };
    // On a busy machine the buyer never wins the race, so the first two rounds are none.
    if (round === 0) await clock().then(pay);
    else if (round === 1) await pay().then(clock);
    else await chance(clock, pay);
    outcomes.push(await settle(saleId));
  }
  expect(Object.keys(count(outcomes)).toSorted()).toEqual([
    'cancelled/cancelled, item available, kept 0',
    SOLD,
  ]);
});

it('a purchase is cancelled or paid, and never both', async () => {
  const outcomes: string[] = [];
  for (let round = 0; round < 40; round += 1) {
    const { owner, buyer, saleId } = await addSale('declined');
    await steps.step(saleId);
    const path = `/sales/${saleId}/pay`;
    const paymentRef = (await send(buyer, path)).body.clientSecret?.replace('_secret', '') ?? '';
    const who = round % 2 === 0 ? owner : buyer;
    let cancelled: Answer | undefined;
    await chance(
      async () => {
        cancelled = await send(who, `/sales/${saleId}/cancel`);
      },
      async () => {
        await api.payments.finishAsBuyer(paymentRef);
        await Promise.all([send(buyer, path), steps.step(saleId)]);
      },
    );
    const end = await settle(saleId);
    // Only a buyer who has paid already is too late.
    expect(['200', 'too_late']).toContain(String(cancelled?.code));
    expect(end.endsWith(', item available, kept 0')).toBe(cancelled?.code === 200);
    expect(end === SOLD).toBe(cancelled?.code === 'too_late');
    outcomes.push(end.split(',')[0] ?? '');
  }
  expect(Object.keys(count(outcomes))).toEqual(
    expect.arrayContaining(['sold/paid', 'cancelled/refunded']),
  );
});

it('two sides who cancel at once end it for one reason', async () => {
  for (let round = 0; round < 10; round += 1) {
    const { owner, buyer, saleId } = await addSale();
    const answers = await Promise.all([
      send(owner, `/sales/${saleId}/cancel`),
      send(buyer, `/sales/${saleId}/cancel`),
      steps.step(saleId),
    ]);
    const codes = answers.flatMap((answer) => (answer ? String(answer.code) : []));
    // The charge can be first. Then the buyer is too late, and the seller is not.
    expect(['200,sale_over', 'sale_over,200', '200,too_late']).toContain(codes.join());
    expect(await settle(saleId)).toMatch(/, item available, kept 0$/);
  }
});

it('a booth sale stands or asks first, and the card is sold once', async () => {
  const outcomes: string[] = [];
  for (let round = 0; round < 40; round += 1) {
    const { owner, itemId, saleId } = await addSale();
    const sell = (body: Record<string, unknown>) =>
      send(owner, `/items/${itemId}/mark-sold`, { priceCents: 100, showId: null, ...body });
    const clientId = randomUUID();
    let sold: Answer | undefined;
    await chance(
      async () => {
        sold = await sell({ clientId });
      },
      () => Promise.all([steps.step(saleId), steps.step(saleId)]),
    );
    const isAsked = sold?.code === 'sold_online';
    expect(isAsked ? await look(saleId) : SOLD).toBe(SOLD);
    if (isAsked) sold = await sell({ clientId, cancelsOnlineSale: true });
    expect(sold?.code).toBe(201);
    const end = await settle(saleId);
    expect(end).toMatch(/, item completed, kept 0$/);
    outcomes.push(end.split(',')[0] ?? '');
    const active = and(eq(reservations.itemId, itemId), isNull(reservations.releasedAt));
    expect(await api.db.$count(reservations, active)).toBe(0);
  }
  // Nothing was taken, it was taken too late, or it was paid first.
  expect(Object.keys(count(outcomes)).length).toBeGreaterThan(1);
});

it('never answered any of this with an error of our own', () => {
  expect(api.reportError).not.toHaveBeenCalled();
});
