import { randomUUID } from 'node:crypto';

import { itemPhotos, items, type JobSender, sealedProducts } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { cleanPhotos, processPhoto, removePhotos } from '../src/photos/process.ts';
import * as pictures from '../src/photos/run.ts';
import { cornersAt, photograph, psaLabel, rawCard, slab, toJpeg } from './slab/draw.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

vi.mock(import('../src/photos/run.ts'), { spy: true });

let inventory: TestInventory;
let server: FakeStorage;
let storage: PhotoStorage;
let photo: Uint8Array<ArrayBuffer>;
const send = vi.fn<JobSender['send']>(async () => {});
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  server = await startFakeStorage();
  storage = createSupabaseStorage({
    url: server.url,
    secretKey: 'sb_secret_test',
    maxBytes: 2_000_000,
  });
  await storage.prepare();
  const create = { width: 600, height: 800, channels: 3, background: '#2040a0' } as const;
  photo = new Uint8Array(await sharp({ create }).jpeg().toBuffer());
});
beforeEach(async () => {
  server.files.clear();
  server.mode = 'ok';
  send.mockClear();
  await inventory.db.delete(itemPhotos);
});
afterAll(async () => {
  await server.close();
  await inventory.close();
});

const process = (photoId: string) =>
  processPhoto(
    { pool: inventory.pool, storage, jobs: { send } },
    photoId,
    new AbortController().signal,
  );
const files = () => [...server.files.keys()].toSorted();
async function rowOf(id: string) {
  const [row] = await inventory.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
  return row;
}
/** A photo that someone has just uploaded. */
async function upload(
  itemId: string,
  values: Partial<typeof itemPhotos.$inferInsert> = {},
  file: Uint8Array<ArrayBuffer> | null = photo,
): Promise<string> {
  const id = randomUUID();
  await inventory.db
    .insert(itemPhotos)
    .values({ id, itemId, kind: 'front', status: 'processing', ...values });
  if (file !== null) await storage.upload(`incoming/${id}`, file, 'image/jpeg');
  return id;
}
const RAW = { grader: null, grade: null };
async function makeBox(itemId: string): Promise<void> {
  const [box] = await inventory.db
    .insert(sealedProducts)
    .values({
      sport: 'baseball',
      brand: 'Topps',
      year: '2024',
      name: 'A',
      boxType: 'hobby_box',
      source: 'seller',
      searchWords: ['topps'],
    })
    .returning();
  await inventory.db
    .update(items)
    .set({ cardId: null, sealedProductId: box?.id })
    .where(eq(items.id, itemId));
}

describe('processing a photo', () => {
  it('makes the pictures and deletes the upload', async () => {
    const id = await upload(await inventory.addItem(RAW));
    await process(id);
    // The photo itself stays too, so that somebody can still show us the corners.
    expect(files()).toEqual([
      `photos/${id}/1-large.webp`,
      `photos/${id}/1-thumbnail.webp`,
      `photos/${id}/original`,
    ]);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'ready',
      rendering: 1,
      originalType: 'image/jpeg',
      problem: null,
    });
    const total = [...server.files.values()].reduce((sum, file) => sum + file.body.length, 0);
    expect(row?.storedBytes).toBe(total);
    // The same job again changes nothing.
    await process(id);
    expect(await rowOf(id)).toEqual(row);
  });

  it('makes a studio picture of a slab, and makes it again from the original', async () => {
    const itemId = await inventory.addItem({ certNumber: '84512277' });
    const shapes = slab(345, 330, psaLabel('84512277'));
    const id = await upload(itemId, {}, new Uint8Array(await toJpeg(await photograph(shapes))));
    await process(id);
    const names = (rendering: number) => [
      `photos/${id}/${rendering}-large.webp`,
      `photos/${id}/${rendering}-thumbnail.webp`,
      `photos/${id}/original`,
    ];
    expect(files()).toEqual(names(1));
    const first = await rowOf(id);
    expect(first).toMatchObject({
      status: 'ready',
      originalType: 'image/jpeg',
      corners: null,
      checks: { cornerState: 'found', numbers: [{ grader: 'PSA', number: '84512277' }] },
    });
    const total = [...server.files.values()].reduce((sum, file) => sum + file.body.length, 0);
    expect(first?.storedBytes).toBe(total);
    expect(total).toBeLessThan(1_700_000); // both sides together stay below 3.5 megabytes

    const corners = cornersAt(345, 330);
    await inventory.db
      .update(itemPhotos)
      .set({ status: 'processing', corners })
      .where(eq(itemPhotos.id, id));
    await process(id);
    expect(files()).toEqual(names(2));
    expect(await rowOf(id)).toMatchObject({ corners, checks: { cornerState: 'set' } });
  });

  it('does not look for the slab again when only the backdrop changes', async () => {
    const itemId = await inventory.addItem({ certNumber: '84512277' });
    const id = await upload(
      itemId,
      {},
      new Uint8Array(await toJpeg(await photograph(slab(345, 330)))),
    );
    await process(id);
    const checks = (await rowOf(id))?.checks;
    if (!checks) throw new Error('No checks');
    // Corners that a new search would not give.
    const foundCorners = cornersAt(350, 335);
    const settings = { backdrop: 'white', shadowIntensity: 1, bevelHighlight: true } as const;
    await inventory.db
      .update(itemPhotos)
      .set({ status: 'processing', settings, checks: { ...checks, foundCorners } })
      .where(eq(itemPhotos.id, id));
    await process(id);
    const row = await rowOf(id);
    expect(row).toMatchObject({ corners: null, checks: { cornerState: 'found', foundCorners } });
  });

  it('keeps the studio picture when the item became a sealed box for a moment', async () => {
    const itemId = await inventory.addItem(RAW);
    await makeBox(itemId);
    const id = await upload(itemId, { rendering: 1, originalType: 'image/jpeg' }, null);
    await storage.upload(`photos/${id}/original`, photo, 'image/jpeg');
    await process(id);
    const kept = { status: 'ready', rendering: 1, originalType: 'image/jpeg' };
    expect(await rowOf(id)).toMatchObject(kept);
    expect(files()).toEqual([`photos/${id}/original`]);
  });

  it('makes a studio picture of a card without a case, and reads no number on it', async () => {
    const itemId = await inventory.addItem(RAW);
    const card = await toJpeg(await photograph(rawCard(300, 300)));
    const id = await upload(itemId, {}, new Uint8Array(card));
    await process(id);
    const row = await rowOf(id);
    expect(row).toMatchObject({
      status: 'ready',
      originalType: 'image/jpeg',
      corners: null,
      checks: { cornerState: 'found', warnings: [], measured: null, numbers: [] },
    });
    expect(files()).toContain(`photos/${id}/original`);
  });

  it('shows the whole photo of a sealed box', async () => {
    const itemId = await inventory.addItem(RAW);
    await makeBox(itemId);
    const id = await upload(itemId, {});
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'ready', originalType: null, checks: null });
  });

  it('makes no studio picture of other photos of a slab', async () => {
    const itemId = await inventory.addItem({ certNumber: '84512277' });
    const id = await upload(itemId, { kind: 'other' });
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'ready', originalType: null, checks: null });
  });

  it('puts a new front in the place of the old one, but keeps other photos', async () => {
    const itemId = await inventory.addItem(RAW);
    const ids: string[] = [];
    for (const kind of ['front', 'other', 'other', 'front'] as const) {
      const id = await upload(itemId, { kind });
      await process(id);
      ids.push(id);
    }
    const left = await inventory.db.select({ id: itemPhotos.id }).from(itemPhotos);
    expect(left.map((one) => one.id).toSorted()).toEqual(ids.slice(1).toSorted());
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'photos.remove', {
      photoIds: [ids[0]],
    });
  });

  it.each<[string, Uint8Array<ArrayBuffer> | null, string]>([
    ['is not there', null, 'missing'],
    ['is not a picture', new Uint8Array(Buffer.from('hello')), 'unsupported_type'],
  ])('says why it rejects an upload that %s', async (_, file, problem) => {
    const id = await upload(await inventory.addItem(RAW), {}, file);
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'rejected', problem, rendering: 0 });
    expect(files()).toEqual([]);
  });

  it('leaves everything as it was when the storage does not answer, so that it can try again', async () => {
    const id = await upload(await inventory.addItem(RAW));
    server.mode = 'down';
    await expect(process(id)).rejects.toThrow('Supabase Storage');
    expect(await rowOf(id)).toMatchObject({ status: 'processing', rendering: 0 });
    server.mode = 'ok';
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'ready' });
  });

  it('does not let a photo that is late take the place of a newer one', async () => {
    const itemId = await inventory.addItem(RAW);
    const late = await upload(itemId, { createdAt: new Date(Date.now() - 60_000) });
    const newer = await upload(itemId);
    await process(newer);
    await process(late);
    const left = await inventory.db.select({ id: itemPhotos.id }).from(itemPhotos);
    expect(left).toEqual([{ id: newer }]);
    expect(files().every((key) => key.includes(newer))).toBe(true);
  });

  it('does not overwrite what has changed in the meantime', async () => {
    const id = await upload(await inventory.addItem(RAW));
    const running = process(id);
    await inventory.db
      .update(itemPhotos)
      .set({ status: 'ready', rendering: 2 })
      .where(eq(itemPhotos.id, id));
    await running;
    expect(await rowOf(id)).toMatchObject({ status: 'ready', rendering: 2, checks: null });
  });

  it('leaves no files of a photo that is deleted in the meantime', async () => {
    const itemId = await inventory.addItem(RAW);
    const id = await upload(itemId);
    const running = process(id);
    await expect.poll(files).toContain(`incoming/${id}`);
    await inventory.db.delete(items).where(eq(items.id, itemId));
    await running;
    expect(await rowOf(id)).toBeUndefined();
    expect(files()).toEqual([]);
  });
});

it('blames the file when its process ends by itself twice, and not the storage', async () => {
  const id = await upload(await inventory.addItem(RAW));
  const run = vi.spyOn(pictures, 'runPictures').mockRejectedValue(new Error('ended with SIGSEGV'));
  await process(id);
  expect(run).toHaveBeenCalledTimes(2);
  run.mockRestore();
  expect(await rowOf(id)).toMatchObject({ status: 'rejected', problem: 'failed' });
});

it('takes away what an earlier try has left of a photo that is gone', async () => {
  const id = randomUUID();
  await storage.upload(`photos/${id}/1-large.webp`, photo, 'image/webp');
  await process(id);
  expect(files()).toEqual([]);
});

it('deletes all files of a photo, and only of that one', async () => {
  const [a, b] = [randomUUID(), randomUUID()];
  for (const key of [
    `incoming/${a}`,
    `photos/${a}/original`,
    `photos/${a}/2-large.webp`,
    `photos/${b}/1-large.webp`,
  ]) {
    await storage.upload(key, photo, 'image/jpeg');
  }
  await removePhotos(storage, [a]);
  expect(files()).toEqual([`photos/${b}/1-large.webp`]);
});

describe('cleaning up', () => {
  const HOUR = 3_600_000;
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
  const clean = () => cleanPhotos({ pool: inventory.pool, storage });
  const makeOld = (...keys: string[]) => {
    for (const key of keys) {
      const file = server.files.get(key);
      if (file !== undefined) file.createdAt = ago(4);
    }
  };

  it('forgets uploads that nobody finished', async () => {
    const itemId = await inventory.addItem(RAW);
    const waiting = await upload(itemId, { status: 'waiting', updatedAt: ago(4) });
    const recent = await upload(itemId, { status: 'waiting' });
    const orphan = `incoming/${randomUUID()}`; // came after its photo was dealt with
    await storage.upload(orphan, photo, 'image/jpeg');
    makeOld(`incoming/${waiting}`, orphan);
    await clean();
    expect(await rowOf(waiting)).toBeUndefined();
    expect(await rowOf(recent)).toMatchObject({ status: 'waiting' });
    expect(files()).toEqual([`incoming/${recent}`]);
  });

  it('gives up on a photo only when no job is left for it', async () => {
    const itemId = await inventory.addItem(RAW);
    const old = { updatedAt: ago(4) };
    const [stuck, again, queued] = [
      await upload(itemId, old),
      await upload(itemId, { ...old, rendering: 2 }, null),
      await upload(itemId, old),
    ];
    makeOld(`incoming/${stuck}`, `incoming/${queued}`);
    await sendTestJob(inventory.database, 'photos.process', { photoId: queued });
    await clean();
    expect(await rowOf(stuck)).toMatchObject({ status: 'rejected', problem: 'failed' });
    // It still has the picture that it had.
    expect(await rowOf(again)).toMatchObject({ status: 'ready', problem: 'failed', rendering: 2 });
    // Many photos can wait in front of this one.
    expect(await rowOf(queued)).toMatchObject({ status: 'processing' });
    expect(files()).toEqual([`incoming/${queued}`]);
  });

  it('forgets a rejected photo after a week, with what is left of it', async () => {
    const itemId = await inventory.addItem(RAW);
    const rejected = { status: 'rejected', problem: 'damaged' } as const;
    const old = await upload(itemId, { ...rejected, updatedAt: ago(8 * 24) }, null);
    const recent = await upload(itemId, { ...rejected, updatedAt: ago(6 * 24) }, null);
    await storage.upload(`photos/${old}/1-large.webp`, photo, 'image/webp');
    await clean();
    expect(await rowOf(old)).toBeUndefined();
    expect(await rowOf(recent)).toBeDefined();
    expect(files()).toEqual([]);
  });
});
