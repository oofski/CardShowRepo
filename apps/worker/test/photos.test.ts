import { randomUUID } from 'node:crypto';

import { itemPhotos, items, type JobSender } from '@app/db';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { cleanPhotos, processPhoto, removePhotos } from '../src/photos/process.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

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

describe('processing a photo', () => {
  it('makes the pictures and deletes the upload', async () => {
    const id = await upload(await inventory.addItem(RAW));
    await process(id);
    expect(files()).toEqual([`photos/${id}/1-large.webp`, `photos/${id}/1-thumbnail.webp`]);
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: 'ready', rendering: 1, originalType: null, problem: null });
    const total = [...server.files.values()].reduce((sum, file) => sum + file.body.length, 0);
    expect(row?.storedBytes).toBe(total);
    // The same job again changes nothing.
    await process(id);
    expect(await rowOf(id)).toEqual(row);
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

it('cleans up after uploads that nobody finished', async () => {
  const itemId = await inventory.addItem(RAW);
  const old = new Date(Date.now() - 4 * 3_600_000);
  const waiting = await upload(itemId, { status: 'waiting', updatedAt: old });
  const recent = await upload(itemId, { status: 'waiting' });
  const stuck = await upload(itemId, { updatedAt: old });
  const stuckAgain = await upload(itemId, { updatedAt: old, rendering: 2 }, null);
  const orphan = `incoming/${randomUUID()}`; // came after its photo was dealt with
  await storage.upload(orphan, photo, 'image/jpeg');
  for (const key of [`incoming/${waiting}`, `incoming/${stuck}`, orphan]) {
    const file = server.files.get(key);
    if (file !== undefined) file.createdAt = old;
  }
  await cleanPhotos({ pool: inventory.pool, storage });
  expect(await rowOf(waiting)).toBeUndefined();
  expect(await rowOf(recent)).toMatchObject({ status: 'waiting' });
  expect(await rowOf(stuck)).toMatchObject({ status: 'rejected', problem: 'failed' });
  // It still has the picture that it had.
  expect(await rowOf(stuckAgain)).toMatchObject({
    status: 'ready',
    problem: 'failed',
    rendering: 2,
  });
  expect(files()).toEqual([`incoming/${recent}`]);
});
