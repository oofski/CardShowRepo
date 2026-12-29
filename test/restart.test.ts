import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { takeBackTestJobs } from '@app/db/testing';
import { expect, inject, it, onTestFinished } from 'vitest';

import { DAY, type Person, startTestApi } from '../apps/api/test/test-api.ts';
import { startServer } from './load/database.ts';
import { startService } from './load/services.ts';
import { serveStripe } from './load/stand-ins.ts';
import { marketTools } from './market-tools.ts';
import { startQuickWorker } from './quick-worker.ts';

// What only real processes show: one of them ends in the middle of something, and nothing is lost or there twice.

it('keeps every sale, offer and item when Postgres ends twice while 20 people work', async () => {
  // It starts again in the same container, so that it keeps its port.
  const server = await startServer(
    [],
    ['sh', '-c', 'while :; do docker-entrypoint.sh postgres; done'],
  );
  onTestFinished(server.stop);
  const api = await startTestApi(server.url, { connections: 10 });
  onTestFinished(() => api.close());
  const now = Date.now();
  const showId = await api.addShow({ startsAt: new Date(now - DAY), endsAt: new Date(now + DAY) });
  const owners = await Promise.all(Array.from({ length: 20 }, () => api.addPerson()));
  const shops = await Promise.all(
    owners.map(async (owner) => {
      const sellerId = await api.addSeller(owner, { plan: 'team' });
      await api.addBooth(showId, sellerId);
      return { owner, sellerId };
    }),
  );

  let isOver = false;
  let refusals = 0;
  /** As the app does it: the same request again, until there is an answer. */
  async function must<T>(who: Person, path: string, body: Record<string, unknown>): Promise<T> {
    for (;;) {
      const response = await api.call(who, 'POST', `/v1${path}`, body);
      if (response.statusCode < 300) return response.json<T>();
      expect(response.json()).toMatchObject({ error: { code: 'unavailable' } });
      refusals += 1;
      await sleep(200); // and not five seconds, so that some of them come while it is still away
    }
  }
  const told = { items: new Set<string>(), offers: new Set<string>(), sales: new Set<string>() };
  const card = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf' };
  let count = 0;
  /** Adds a card, shows it to everyone, and gets an offer for it or sells it. */
  async function work({ owner, sellerId }: (typeof shops)[number], neighbour: Person) {
    for (let number = 0; !isOver || number < 3; number += 1) {
      count += 1;
      const typed = { ...card, cardNumber: String(count), player: `Player ${count}` };
      const { id } = await must<{ id: string }>(owner, '/items', {
        clientId: randomUUID(),
        sellerId,
        card: typed,
        ships: false,
      });
      told.items.add(id);
      const change = { itemIds: [id], visibility: 'live' };
      expect(await must(owner, '/items/bulk', change)).toMatchObject({ refused: [] });
      const clientId = randomUUID();
      if (number % 2 === 0) {
        const offer = { clientId, channel: 'booth', amountCents: 500 };
        told.offers.add((await must<{ id: string }>(neighbour, `/items/${id}/offers`, offer)).id);
      } else {
        const sale = { clientId, priceCents: 900, showId: null };
        told.sales.add((await must<{ id: string }>(owner, `/items/${id}/mark-sold`, sale)).id);
      }
    }
  }
  async function endPostgresTwice(): Promise<void> {
    // Once as for an update, and once as when the power is gone.
    for (const how of ['fast', 'immediate']) {
      await sleep(1_500);
      await server.exec('pg_ctl', 'stop', '--no-wait', '--mode', how);
    }
    await sleep(1_500);
    isOver = true;
  }
  await Promise.all([
    ...shops.map((shop, index) => work(shop, owners[(index + 1) % owners.length] ?? shop.owner)),
    endPostgresTwice(),
  ]);

  expect(refusals).toBeGreaterThan(0);
  for (const [table, ids] of Object.entries(told)) {
    const rows = await api.database.query(`select id from app.${table}`);
    expect(new Set(rows.map(({ id }) => id))).toEqual(ids);
    expect(rows).toHaveLength(ids.size);
  }
});

it('charges a card once when the worker is killed while Stripe does it', async () => {
  const api = await startTestApi(inject('databaseServerUrl'));
  onTestFinished(() => api.close());
  const quick = await startQuickWorker(api);
  onTestFinished(() => quick.stop());
  const { addBuyer, addCopy, addShop, must, settle } = marketTools(api, quick);
  const [shop, buyer] = [await addShop(), await addBuyer()];
  await settle();
  const typed = { sport: 'golf', brand: 'Topps', year: '2024', setName: 'Race', cardNumber: '1' };
  const card = { ...typed, player: 'Someone' };
  const { itemId } = await addCopy(shop, { card }, { grade: '10', priceCents: null });

  // Stripe has charged the card, and the answer does not come.
  const [charged, never] = [Promise.withResolvers<void>(), new Promise<void>(() => {})];
  let confirmations = 0;
  const stripe = await serveStripe(api.payments, async (name) => {
    if (name !== 'confirmPayment') return;
    confirmations += 1;
    charged.resolve();
    if (confirmations === 1) await never;
  });
  onTestFinished(stripe.close);
  const start = () =>
    startService('worker', {
      database: api.database,
      authUrl: api.auth.url,
      storageUrl: api.storage.url,
      stripeUrl: stripe.url,
    });

  const terms = { channel: 'online', amountCents: 5_000, paymentMethodId: buyer.cardRef };
  const offer = await must<{ id: string }>(buyer, 'POST', `/items/${itemId}/offers`, terms);
  await must(shop.owner, 'POST', `/offers/${offer.id}/accept`);
  const saleNow = async () => {
    const [sale] = await api.database.query('select payment_state as state from app.sales');
    return sale?.['state'];
  };
  const first = await start();
  await charged.promise;
  await first.end('SIGKILL');
  expect(await saleNow()).toBe('processing');

  const second = await start();
  onTestFinished(async () => {
    await second.end('SIGTERM');
  });
  // Two minutes later the job of the dead one is free again. No webhook has come meanwhile.
  await api.database.query(
    `update pgboss.job set started_on = started_on - interval '2 minutes' where state = 'active'`,
  );
  await takeBackTestJobs(api.database, 'payments.step');
  // Nobody tells the worker of a job that was taken back. It looks for one every 30 seconds.
  await expect.poll(saleNow, { timeout: 45_000 }).toBe('paid');
  expect(confirmations).toBe(1);
  expect(api.payments.payments()).toMatchObject([{ status: 'paid', paidCents: 5_000 }]);
  expect(await api.database.query('select kind, status from app.money_moves')).toEqual([
    { kind: 'charge', status: 'done' },
  ]);
});
