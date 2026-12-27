import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { itemPhotos, items, startQueueWorker } from '@app/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it, onTestFinished } from 'vitest';

import { addPhoto } from '../src/photos.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

const MOST = businessConfig.photos.openPerSeller;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 10 });
});
afterAll(() => api.close());

const times = <T>(count: number, make: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, index) => make(index)));

/** A seller with so many slabs, and so many photos under way on another one. */
async function addSeller({ slabs, underWay = 0 }: { slabs: number; underWay?: number }) {
  const owner = await api.addPerson();
  const sellerId = await api.addSeller(owner);
  const slab = { grader: 'PSA', grade: '9' } as const;
  const itemIds = await times(slabs, () => api.addItem(sellerId, slab));
  const busy = await api.addItem(sellerId);
  await times(underWay, (index) =>
    api.addPhoto(busy, {
      kind: 'other',
      status: index % 2 === 0 ? 'waiting' : 'processing',
      rendering: 0,
    }),
  );
  return { owner, sellerId, itemIds, busy };
}
const add = async (who: Person, itemId = '') => {
  const body = { kind: 'front', contentType: 'image/jpeg', bytes: 1_000 };
  const response = await api.call(who, 'POST', `/v1/items/${itemId}/photos`, body);
  const { photo, error } = response.json<{ photo?: { id: string }; error?: { code: string } }>();
  return error === undefined
    ? { code: String(response.statusCode), photoId: photo?.id ?? '' }
    : { code: `${response.statusCode} ${error.code}`, photoId: '' };
};
const finish = (who: Person, itemId = '', photoId = '') =>
  api.call(who, 'POST', `/v1/items/${itemId}/photos/${photoId}/uploaded`, {});
const underWayOf = (sellerId: string) =>
  api.db.$count(
    itemPhotos,
    and(
      inArray(itemPhotos.status, ['waiting', 'processing']),
      sql`${itemPhotos.itemId} in (select id from ${items} where seller_id = ${sellerId})`,
    ),
  );

it('stop at the limit of a seller, also from 30 phones at once, and take no place from others', async () => {
  const { owner, sellerId, itemIds } = await addSeller({ slabs: 30, underWay: MOST - 2 });
  const other = await addSeller({ slabs: 1 });
  const startedAt = performance.now();
  const [answers, others] = await Promise.all([
    times(30, (index) => add(owner, itemIds[index])),
    add(other.owner, other.itemIds[0]),
  ]);
  expect(performance.now() - startedAt).toBeLessThan(4_000);
  const codes = Map.groupBy(answers, ({ code }) => code);
  expect(codes.get('201')).toHaveLength(2);
  expect(codes.get('409 too_many_uploads')).toHaveLength(28);
  expect(others.code).toBe('201');
  expect(await underWayOf(sellerId)).toBe(MOST);
});

it('that have a place can always finish, and a picture that is made again needs one', async () => {
  const { owner, sellerId, itemIds, busy } = await addSeller({ slabs: 2, underWay: MOST - 1 });
  const [first = '', second = ''] = itemIds;
  const { photoId } = await add(owner, first);
  expect((await add(owner, second)).code).toBe('409 too_many_uploads');
  expect((await finish(owner, first, photoId)).statusCode).toBe(200);

  const ready = await api.addPhoto(second, { originalType: 'image/jpeg' });
  const change = () =>
    api.call(owner, 'PATCH', `/v1/items/${second}/photos/${ready}`, { corners: null });
  expect((await change()).json()).toMatchObject({ error: { code: 'too_many_uploads' } });
  expect(await underWayOf(sellerId)).toBe(MOST);
  const isReady = and(eq(itemPhotos.itemId, busy), eq(itemPhotos.status, 'processing'));
  await api.db.update(itemPhotos).set({ status: 'ready', rendering: 1 }).where(isReady);
  expect((await change()).statusCode).toBe(200);
});

it('do not wait for an import, which holds the seller for seconds', async () => {
  const { owner, sellerId, itemIds } = await addSeller({ slabs: 1 });
  await api.asOwner.transaction(async (tx) => {
    await tx.execute(sql`select from app.seller_accounts where id = ${sellerId} for update`);
    expect((await add(owner, itemIds[0])).code).toBe('201');
  });
});

it('do not wait for the uploads of another seller', async () => {
  const [busy, other] = [await addSeller({ slabs: 1 }), await addSeller({ slabs: 1 })];
  await api.db.transaction(async (tx) => {
    const photo = { id: randomUUID(), itemId: busy.itemIds[0] ?? '', kind: 'front' } as const;
    await addPhoto(tx, photo); // and it has its locks until the end
    expect((await add(other.owner, other.itemIds[0])).code).toBe('201');
  });
});

/** The photos in the order in which a worker takes them. */
async function takeAll(count: number): Promise<string[]> {
  const taken: string[] = [];
  const hooks = { onQueueError: () => {}, onQueueWarning: () => {}, onJobError: () => {} };
  const worker = await startQueueWorker(api.database.config, hooks);
  onTestFinished(() => worker.stop(1_000));
  await worker.handle('photos.process', async ({ photoId }) => void taken.push(photoId));
  await expect.poll(() => taken.length, { timeout: 15_000 }).toBe(count);
  return taken;
}

it('of a seller with many of them let the first ones of others pass', async () => {
  await api.database.query(`delete from pgboss.job where name = 'photos.process'`);
  const many = await addSeller({ slabs: 40 });
  const few = await addSeller({ slabs: 2 });
  const upload = async ({ owner, itemIds }: typeof many) => {
    const added = await times(itemIds.length, (index) => add(owner, itemIds[index]));
    const answers = await times(added.length, (index) =>
      finish(owner, itemIds[index], added[index]?.photoId),
    );
    expect(new Set(answers.map(({ statusCode }) => statusCode))).toEqual(new Set([200]));
    return added.map(({ photoId }) => photoId);
  };
  await upload(many);
  // A worker has done the first ten, so 30 wait.
  const done = await api.database.query(
    `delete from pgboss.job where id in (select id from pgboss.job where name = 'photos.process'
       order by priority desc, created_on limit 10) returning data ->> 'photoId' as id`,
  );
  const ids = done.map(({ id }) => String(id));
  await api.db.update(itemPhotos).set({ status: 'ready' }).where(inArray(itemPhotos.id, ids));

  const first = await upload(few);
  const taken = await takeAll(32);
  expect(taken.slice(0, 2).toSorted()).toEqual(first.toSorted());
});

it('of everybody come one after the other for the first ten of each', async () => {
  const [many, few] = [await addSeller({ slabs: 30 }), await addSeller({ slabs: 1 })];
  for (const { owner, itemIds } of [many, few]) {
    const added = await times(itemIds.length, (index) => add(owner, itemIds[index]));
    await times(added.length, (index) => finish(owner, itemIds[index], added[index]?.photoId));
  }
  const taken = await takeAll(31);
  const [photo] = await api.db
    .select({ id: itemPhotos.id })
    .from(itemPhotos)
    .where(eq(itemPhotos.itemId, few.itemIds[0] ?? ''));
  expect(taken.indexOf(photo?.id ?? '')).toBe(10); // and not number 31
});
