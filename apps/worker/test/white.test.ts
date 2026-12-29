import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { itemPhotos, items } from '@app/db';
import { type Corners, DEFAULT_STUDIO_SETTINGS } from '@app/domain';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';

import { cleanPhotos, processPhoto, removePhotos } from '../src/photos/process.ts';
import { runPictures, runWhite } from '../src/photos/run.ts';
import { makeWhite } from '../src/photos/white.ts';
import { cornersAt, photograph, psaLabel, rawCard, slab, toJpeg } from './slab/draw.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

vi.mock(import('node:child_process'), { spy: true });

let inventory: TestInventory;
let server: FakeStorage;
let storage: PhotoStorage;
beforeAll(async () => {
  inventory = await startTestInventory(inject('databaseServerUrl'));
  server = await startFakeStorage();
  storage = createSupabaseStorage({
    url: server.url,
    secretKey: 'sb_secret_test',
    maxBytes: 2_000_000,
  });
  await storage.prepare();
});
beforeEach(async () => {
  server.files.clear();
  await inventory.db.delete(itemPhotos);
});
afterAll(async () => {
  await server.close();
  await inventory.close();
});

const { signal } = new AbortController();
const white = (photoId: string) => makeWhite({ pool: inventory.pool, storage }, photoId, signal);
const whiteFiles = () => [...server.files.keys()].filter((key) => key.startsWith('white/'));
async function rowOf(id: string) {
  const [row] = await inventory.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
  return row;
}
const SLAB = { certNumber: '84512277' };
const RAW = { grader: null, grade: null };
const slabPhoto = (grain?: number) =>
  photograph(slab(345, 330, psaLabel(SLAB.certNumber)), grain === undefined ? {} : { grain });

/** A photo whose pictures are there, as buyers see it. */
async function addPhoto(
  item: Parameters<TestInventory['addItem']>[0],
  picture: Awaited<ReturnType<typeof photograph>>,
  values: Partial<typeof itemPhotos.$inferInsert> = {},
): Promise<{ id: string; itemId: string }> {
  const [id, itemId] = [randomUUID(), await inventory.addItem(item)];
  await inventory.db
    .insert(itemPhotos)
    .values({ id, itemId, kind: 'front', status: 'processing', ...values });
  await storage.upload(`incoming/${id}`, new Uint8Array(await toJpeg(picture)), 'image/jpeg');
  await makePictures(id);
  return { id, itemId };
}
const makePictures = (id: string) =>
  processPhoto({ pool: inventory.pool, storage, jobs: { send: async () => {} } }, id, signal);

/** The picture itself, with the least of the three colours at a place, 0 to 255. */
async function open(file: Buffer) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => {
    const start = (y * info.width + x) * info.channels;
    return Math.min(...data.subarray(start, start + 3));
  };
  return { ...info, at };
}

/** What it is, how it gets there, and a place right below it. */
it.each<[string, () => ReturnType<typeof addPhoto>, below: number]>([
  ['slab', async () => addPhoto(SLAB, await slabPhoto()), 2_100],
  ['card without a case', async () => addPhoto(RAW, await photograph(rawCard(300, 300))), 1_950],
  [
    'very grainy photo',
    async () => addPhoto(SLAB, await slabPhoto(60), { corners: cornersAt(345, 330) }),
    2_100,
  ],
])('makes a JPEG on white of a %s, and leaves what buyers see alone', async (_, add, below) => {
  const { id } = await add();
  const row = await rowOf(id);
  expect(row).toMatchObject({ status: 'ready', rendering: 1 });
  const before = new Map(server.files);
  await white(id);

  const key = `white/${id}-1.jpg`;
  expect(whiteFiles()).toEqual([key]);
  const file = server.files.get(key);
  expect(file?.contentType).toBe('image/jpeg');
  const body = file?.body ?? Buffer.alloc(0);
  expect(body.length).toBeLessThanOrEqual(450_000);
  const { format, exif, xmp, iptc } = await sharp(body).metadata();
  expect({ format, exif, xmp, iptc }).toEqual({ format: 'jpeg' });
  const { width, height, at } = await open(body);
  expect([width, height]).toEqual([1_440, 2_200]);
  const corners = [at(4, 4), at(1_435, 4), at(1_435, 2_195), at(4, 2_195)];
  expect(Math.min(...corners)).toBeGreaterThanOrEqual(253);
  expect(at(720, below)).toBeLessThan(at(720, 4)); // it stands on something

  // Buyers see what they saw before, on grey.
  expect(await rowOf(id)).toEqual(row);
  for (const [name, { body: was }] of before) expect(server.files.get(name)?.body).toBe(was);
  expect(server.files.size).toBe(before.size + 1);
});

it('shows the same as the picture for buyers, also after the seller has chosen other settings', async () => {
  const settings = { backdrop: 'catalog', shadowIntensity: 0, bevelHighlight: false } as const;
  const { id, itemId } = await addPhoto(SLAB, await slabPhoto(), { settings });
  await white(id);
  const [ours, theirs] = await Promise.all(
    [`white/${id}-1.jpg`, `photos/${id}/1-large.webp`].map((key) =>
      sharp(server.files.get(key)?.body)
        .extract({ left: 200, top: 200, width: 1_040, height: 1_800 }) // the slab alone
        .resize(104, 180)
        .raw()
        .toBuffer(),
    ),
  );
  const apart = ours?.reduce((sum, value, at) => sum + Math.abs(value - (theirs?.[at] ?? 0)), 0);
  expect((apart ?? Infinity) / (ours?.length ?? 1)).toBeLessThan(3);
  expect((await rowOf(id))?.settings).toEqual(settings);

  // The card is without its case by now, and the picture that everybody sees still shows a slab.
  const bare = { ...RAW, certNumber: null };
  await inventory.db.update(items).set(bare).where(eq(items.id, itemId));
  const first = server.files.get(`white/${id}-1.jpg`)?.body;
  await white(id);
  expect(server.files.get(`white/${id}-1.jpg`)?.body.equals(first ?? Buffer.alloc(0))).toBe(true);
});

it('can run twice, and twice at the same time', async () => {
  const { id } = await addPhoto(RAW, await photograph(rawCard(300, 300)));
  await Promise.all([white(id), white(id)]);
  await white(id);
  expect(whiteFiles()).toEqual([`white/${id}-1.jpg`]);
});

it('makes none without corners, of another photo, or while the picture is made again', async () => {
  const { id } = await addPhoto(RAW, await photograph(rawCard(300, 300)));
  const row = await rowOf(id);
  if (!row?.checks) throw new Error('No checks');
  const { checks } = row;
  for (const values of [
    { checks: { ...checks, cornerState: 'unsure' as const } },
    { checks: null },
    { originalType: null },
    { status: 'processing' as const },
  ]) {
    await inventory.db
      .update(itemPhotos)
      .set({ checks, originalType: 'image/jpeg', status: 'ready', ...values })
      .where(eq(itemPhotos.id, id));
    await white(id);
    expect(whiteFiles()).toEqual([]);
  }
});

it('leaves no file of a photo that is gone or made again in the meantime', async () => {
  await white(randomUUID());
  expect(whiteFiles()).toEqual([]);

  const picture = await photograph(rawCard(300, 300));
  const [gone, again] = [await addPhoto(RAW, picture), await addPhoto(RAW, picture)];
  const running = Promise.all([white(gone.id), white(again.id)]);
  await inventory.db.delete(items).where(eq(items.id, gone.itemId));
  await inventory.db.update(itemPhotos).set({ rendering: 2 }).where(eq(itemPhotos.id, again.id));
  await running;
  expect(whiteFiles()).toEqual([]);
});

it('goes at once when the picture is made again, and with the photo', async () => {
  const picture = await photograph(rawCard(300, 300));
  const [mine, other] = [await addPhoto(RAW, picture), await addPhoto(RAW, picture)];
  await white(mine.id);
  await white(other.id);
  await inventory.db
    .update(itemPhotos)
    .set({ status: 'processing' })
    .where(eq(itemPhotos.id, mine.id));
  await makePictures(mine.id);
  expect(whiteFiles()).toEqual([`white/${other.id}-1.jpg`]);

  await white(mine.id);
  expect(whiteFiles()).toEqual([`white/${other.id}-1.jpg`, `white/${mine.id}-2.jpg`]);
  await removePhotos(storage, [mine.id]);
  expect(whiteFiles()).toEqual([`white/${other.id}-1.jpg`]);
});

it('is cleaned up after three hours', async () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  for (const [name, hours] of [
    ['old', 3.1],
    ['new', 2.9],
  ] as const) {
    await storage.upload(`white/${name}.jpg`, new Uint8Array(9), 'image/jpeg');
    const file = server.files.get(`white/${name}.jpg`);
    if (file) file.createdAt = ago(hours);
  }
  await cleanPhotos({ pool: inventory.pool, storage });
  expect(whiteFiles()).toEqual(['white/new.jpg']);
});

it('never opens more than two photos at the same time', async () => {
  const file = await toJpeg(await photograph(rawCard(300, 300)));
  const corners = [
    [300, 300],
    [1_200, 300],
    [1_200, 1_560],
    [300, 1_560],
  ] as const satisfies Corners;
  const started = vi.mocked(spawn).mockClear();
  const options = { timeoutMs: 20_000, signal };
  const known = { state: 'set', corners } as const;
  const side = {
    shape: 'card',
    number: null,
    corners: known,
    settings: DEFAULT_STUDIO_SETTINGS,
  } as const;
  const all = [
    runPictures({ file, slab: side }, options),
    runPictures({ file: Buffer.from('x'), slab: null }, options),
    runWhite({ file, white: { shape: 'card', corners } }, options),
    runWhite({ file, white: { shape: 'card', corners } }, options),
  ];
  expect(started).toHaveBeenCalledTimes(2);
  const results = await Promise.allSettled(all);
  // One that fails gives its place to the next one, too.
  expect(results.map(({ status }) => status)).toEqual([
    'fulfilled',
    'rejected',
    'fulfilled',
    'fulfilled',
  ]);
  expect(started).toHaveBeenCalledTimes(4);
});
