import { randomUUID } from 'node:crypto';

import { blocks, users, wantItems } from '@app/db';
import { cardIdentityKey } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it, onTestFinished } from 'vitest';

import { startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { countUntold } from './load/check.ts';
import { RULES } from './load/rules.ts';
import { startQuickWorker } from './quick-worker.ts';

// The load test only proves something when it notices what is lost.

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const names = { sport: 'baseball', brand: 'Topps', year: '2011', setName: 'Update' } as const;
const card = {
  ...names,
  insertName: '',
  variation: '',
  parallel: '',
  cardNumber: 'US1',
  player: 'Mike Trout',
};

it('notices a card that was sold twice', async () => {
  const sellerId = await api.addSeller(await api.addPerson());
  const itemId = await api.addItem(sellerId, { visibility: 'live', saleState: 'completed' });
  await api.addPublicSale(itemId);
  const findBroken = async () => {
    const broken: string[] = [];
    for (const [rule, query] of Object.entries(RULES)) {
      if ((await api.database.query(query)).length > 0) broken.push(rule);
    }
    return broken;
  };
  expect(await findBroken()).toEqual([]);
  await api.database.query('drop index app.sales_one_per_item'); // or nobody could
  await api.addPublicSale(itemId);
  expect(await findBroken()).toEqual([
    'an item that was sold has one sale, which is as far as the item',
  ]);
});

it('notices that nobody was told of a card, and only those count who may hear of it', async () => {
  const worker = await startQuickWorker(api);
  onTestFinished(worker.stop);
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const people = await Promise.all(Array.from({ length: 3 }, () => api.addPerson()));
  const productKey = cardIdentityKey(card);
  await api.db
    .insert(wantItems)
    .values(
      [...people, owner].map(({ id }) => ({ userId: id, productKey, card, copy: 'any' as const })),
    );
  const [, suspended, blocker] = people;
  if (suspended === undefined || blocker === undefined) throw new Error('Nobody');
  await api.db.update(users).set({ status: 'suspended' }).where(eq(users.id, suspended.id));
  await api.db.insert(blocks).values({ blockerId: blocker.id, blockedId: owner.id });
  const cardId = await api.addCard({ ...card, identityKey: productKey });
  const sinceNow = async () => {
    const [clock] = await api.database.query('select now()::text');
    return String(clock?.['now']);
  };
  await api.addItem(sellerId, { cardId, visibility: 'live' }); // before anybody came
  const since = await sinceNow();
  expect(await countUntold(worker.pool, since)).toBe(0);
  const itemId = await api.addItem(sellerId, { cardId, visibility: 'live' });
  expect(await countUntold(worker.pool, since)).toBe(1);

  // Somebody still has it to do.
  const job = `insert into pgboss.job (id, name, state, start_after, data)
    values ($1, 'listings.changed', $2::pgboss.job_state, now() + interval '1 minute', $3)`;
  const id = randomUUID();
  await api.database.query(job, [id, 'retry', { itemIds: [itemId] }]);
  expect(await countUntold(worker.pool, since)).toBe(0);
  await api.database.query(`update pgboss.job set state = 'failed' where id = $1`, [id]);
  expect(await countUntold(worker.pool, since)).toBe(1);

  await worker.run('listings.changed', { itemIds: [itemId] });
  expect(await countUntold(worker.pool, since)).toBe(0);
});

it('notices a seller who was not told of a bid, and gives the job until the next time', async () => {
  const worker = await startQuickWorker(api);
  onTestFinished(worker.stop);
  const isBroken = async () => {
    const query = RULES['the sellers were told of every open bid that shows'] ?? '';
    return (await api.database.query(query)).length > 0;
  };
  // It shows since the last full hour.
  const bidId = await api.addBid();
  await api.database.query(
    `update app.bids set created_at = date_bin('1 hour', now(), 'epoch') - interval '10 minutes' where id = $1`,
    [bidId],
  );
  expect(await isBroken()).toBe(true); // the job never came
  const job = randomUUID();
  await api.database.query(
    `insert into pgboss.job (id, name, state, start_after, started_on)
     values ($1, 'bids.tell', 'completed', now(), date_bin('1 hour', now(), 'epoch') - interval '1 second')`,
    [job],
  );
  expect(await isBroken()).toBe(false); // it came when nobody could see the bid yet
  await api.database.query(`update pgboss.job set started_on = now() where id = $1`, [job]);
  expect(await isBroken()).toBe(true);
  await worker.run('bids.tell', {});
  expect(await isBroken()).toBe(false);
});
