import { randomUUID } from 'node:crypto';

import { auditLog, items, offers, reservations, users } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseStorage } from '@app/providers';
import { createFakePayments } from '@app/providers/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { expireDeals, startWorker } from '../src/worker.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

let inventory: TestInventory;
let buyerId: string;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  buyerId = randomUUID();
  const age = { ageConfirmed: 18, ageConfirmedAt: new Date() };
  await inventory.db
    .insert(users)
    .values({ id: buyerId, handle: 'buyer', displayName: 'Buyer', ...age });
});
afterAll(() => inventory.close());

const minutes = (count: number) => new Date(Date.now() + count * 60_000);

async function addOffer(expiresAt: Date, status: 'open' | 'accepted' = 'open') {
  const { db, addItem } = inventory;
  const itemId = await addItem({ saleState: status === 'open' ? 'available' : 'reserved' });
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  if (item === undefined) throw new Error('No item');
  const terms = {
    itemTitle: 'A card',
    channel: 'booth',
    amountCents: 100,
    madeBy: 'buyer',
  } as const;
  const [offer] = await db
    .insert(offers)
    .values({ ...terms, itemId, sellerId: item.sellerId, buyerId, status, expiresAt })
    .returning();
  if (offer === undefined) throw new Error('No offer');
  if (status === 'accepted') {
    await db.insert(reservations).values({ itemId, buyerId, offerId: offer.id, expiresAt });
  }
  return { itemId, offerId: offer.id };
}

it('writes down what is over, and leaves the rest alone', async () => {
  const { db, database } = inventory;
  const [over, held] = [await addOffer(minutes(-1)), await addOffer(minutes(-1), 'accepted')];
  const [open, stillHeld] = [await addOffer(minutes(5)), await addOffer(minutes(5), 'accepted')];
  const worker = await startWorker({
    database: database.config,
    logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
    reportError: () => {},
    graders: [],
    notifiers: [],
    payments: createFakePayments().provider,
    storage: createSupabaseStorage({ url: 'http://127.0.0.1:1', secretKey: '', maxBytes: 0 }),
  });
  await sendTestJob(database, 'deals.expire', {});

  const statusOf = async ({ offerId }: { offerId: string }) =>
    (await db.select().from(offers).where(eq(offers.id, offerId)))[0]?.status;
  const stateOf = async ({ itemId }: { itemId: string }) =>
    (await db.select().from(items).where(eq(items.id, itemId)))[0]?.saleState;
  await expect.poll(() => stateOf(held), { timeout: 8_000 }).toBe('available');
  expect(await statusOf(over)).toBe('expired');
  expect([await statusOf(open), await stateOf(stillHeld)]).toEqual(['open', 'reserved']);
  await worker.stop(1_000);

  const [entry] = await db.select().from(auditLog).where(eq(auditLog.entityId, over.offerId));
  expect(entry).toMatchObject({ action: 'offer.expired', actorId: null });
}, 15_000);

it('works in batches until nothing is left, and stops between two when the worker stops', async () => {
  const { db, pool, database } = inventory;
  const { itemId } = await addOffer(minutes(5));
  await database.query(
    `with added as (
      insert into app.items (seller_id, card_id)
      select seller_id, card_id from app.items, generate_series(1, 1200)
      where id = $1 returning id, seller_id)
    insert into app.offers
      (item_id, seller_id, buyer_id, made_by, item_title, channel, amount_cents, expires_at)
    select id, seller_id, $2, 'buyer', 'A card', 'booth', 100, now() from added`,
    [itemId, buyerId],
  );
  const countDue = () =>
    db.$count(offers, and(eq(offers.status, 'open'), eq(offers.amountCents, 100)));
  const before = await countDue();

  const stopping = new AbortController();
  const running = expireDeals(pool, stopping.signal);
  stopping.abort();
  await running;
  expect(before - (await countDue())).toBe(500);
  await expireDeals(pool, new AbortController().signal);
  expect(before - (await countDue())).toBe(1_200);
});
