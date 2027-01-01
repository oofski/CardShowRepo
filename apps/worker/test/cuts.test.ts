import { randomUUID } from 'node:crypto';

import { itemPhotos } from '@app/db';
import { type Corners, type Cut, DEFAULT_STUDIO_SETTINGS, type PhotoChecks } from '@app/domain';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { present, type Raster, SLAB, straighten, warp } from '@app/slab';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, expect, inject, it, vi } from 'vitest';

import { createCutFinder } from '../src/photos/cuts.ts';
import { encode } from '../src/photos/encode.ts';
import { processPhoto } from '../src/photos/process.ts';
import * as pictures from '../src/photos/run.ts';
import { cornersAt, photograph, rawCard, slab, toJpeg } from './slab/draw.ts';
import { oldStage } from './slab/old-stage.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

vi.mock(import('../src/photos/run.ts'), { spy: true });

// The job photos.cut: where the card is on pictures from before D82, which do not say it.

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
/** What the worker does when it starts, and then every five minutes. */
const startWorker = (files = storage) => createCutFinder({ pool: inventory.pool, storage: files });
const run = () => startWorker()(signal);

async function rowOf(id: string) {
  const [row] = await inventory.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
  if (row === undefined) throw new Error('The photo is gone');
  return row;
}
const cutOf = async (id: string) => (await rowOf(id)).checks?.cut;
const file = (key: string) => server.files.get(key)?.body;

const MEASURED = { width: 900, blur: null, labelGlare: 0, cardGlare: 0 };
const CORNERS: Corners = [
  [300, 300],
  [1_200, 300],
  [1_200, 1_560],
  [300, 1_560],
];
const cardPhoto = photograph(rawCard(300, 300));
const slabPhoto = photograph(slab(345, 330));

/** The two kinds of stage, for a card and for a slab. */
const PICTURES: Record<string, () => Promise<{ large: Raster; original: Raster; checks: object }>> =
  {
    'a card on the stage of now': async () => {
      const original = await cardPhoto;
      const large = present(straighten(original, CORNERS, 'card'), DEFAULT_STUDIO_SETTINGS, 'card');
      return { large, original, checks: { foundCorners: CORNERS, measured: null } };
    },
    'a card on the stage of before': async () => {
      const original = await cardPhoto;
      const large = await oldStage(warp(original, CORNERS, 1_120, 1_568), 'card', 7);
      return { large, original, checks: { foundCorners: CORNERS, measured: null } };
    },
    'a slab on the stage of before': async () => {
      const [original, corners] = [await slabPhoto, cornersAt(345, 330)];
      const plate = warp(original, corners, SLAB.width, SLAB.height);
      const large = await oldStage(plate, 'slab', 52);
      return { large, original, checks: { foundCorners: corners, measured: MEASURED } };
    },
  };

/** One as it is in the tables and in the storage since before D82. */
async function addOld(
  name: keyof typeof PICTURES,
  values: Partial<typeof itemPhotos.$inferInsert> = {},
  more: Partial<PhotoChecks> = {},
): Promise<string> {
  const make = PICTURES[name];
  if (make === undefined) throw new Error('No such picture');
  const { large, original, checks } = await make();
  const isSlab = name.startsWith('a slab');
  const itemId = await inventory.addItem(isSlab ? {} : { grader: null, grade: null });
  const id = randomUUID();
  const upload = (key: string, body: Buffer, type: string) =>
    storage.upload(`photos/${id}/${key}`, new Uint8Array(body), type);
  const old = { quality: 80, mostBytes: 50_000, size: { width: 360, height: 550 } };
  await upload(
    '1-large.webp',
    (await encode(large, { quality: 86, mostBytes: 450_000 })).file,
    'image/webp',
  );
  await upload('1-thumbnail.webp', (await encode(large, old)).file, 'image/webp');
  await upload('original', await toJpeg(original), 'image/jpeg');
  await inventory.db.insert(itemPhotos).values({
    id,
    itemId,
    kind: 'front',
    status: 'ready',
    rendering: 1,
    originalType: 'image/jpeg',
    checks: {
      cornerState: 'found',
      warnings: [],
      numbers: [],
      foundCorners: null,
      ...checks,
      ...more,
    } as PhotoChecks,
    ...values,
  });
  return id;
}
const px = (cut: Cut | null | undefined) =>
  cut && [cut.width * 1_440, cut.height * 2_200].map(Math.round);

it('writes down where the card is, and makes only the small picture again', async () => {
  const ids = await Promise.all(Object.keys(PICTURES).map((name) => addOld(name)));
  const before = new Map([...server.files].map(([key, { body }]) => [key, body]));
  const rows = await Promise.all(ids.map(rowOf));
  await run();

  expect(await Promise.all(ids.map(async (id) => px(await cutOf(id))))).toEqual([
    [1_196, 1_676],
    [1_116, 1_564],
    [1_196, 1_976],
  ]);
  expect((await cutOf(ids[2] ?? ''))?.shape).toBe('slab');
  const names = [...before.keys()].toSorted();
  expect([...server.files.keys()].toSorted()).toEqual(names);
  const isSmall = (key: string) => key.endsWith('-thumbnail.webp');
  for (const key of names.filter((name) => !isSmall(name)))
    expect(file(key)).toEqual(before.get(key));
  for (const key of names.filter(isSmall)) {
    const { width, height } = await sharp(file(key)).metadata();
    expect([width, height]).toEqual([600, 917]);
    expect(file(key)?.length).toBeLessThanOrEqual(50_000);
    // The same picture: whoever still has the one from before sees nothing wrong with it.
    const [one, two] = await Promise.all(
      [file(key), before.get(key)].map((each) =>
        sharp(each).resize(90, 138, { fit: 'fill' }).raw().toBuffer(),
      ),
    );
    const apart = one?.reduce((sum, value, at) => sum + Math.abs(value - (two?.[at] ?? 0)), 0);
    expect((apart ?? Infinity) / (one?.length ?? 1)).toBeLessThan(3);
  }
  // Nothing else in the row is another one.
  for (const [index, id] of ids.entries()) {
    const now = await rowOf(id);
    const { cut: _, ...checks } = now.checks ?? {};
    expect({ ...now, checks, updatedAt: null }).toEqual({ ...rows[index], updatedAt: null });
  }
});

it('can run twice, at the same time, and does nothing the second time', async () => {
  const id = await addOld('a card on the stage of before');
  await Promise.all([run(), run()]);
  const row = await rowOf(id);
  expect(px(row.checks?.cut)).toEqual([1_116, 1_564]);
  const download = vi.fn<PhotoStorage['download']>((key) => storage.download(key));
  await startWorker({ ...storage, download })(signal);
  expect(await rowOf(id)).toEqual(row);
  expect(download).not.toHaveBeenCalled();
});

it('is the same as what the worker writes down for a new photo, and for new corners', async () => {
  const [id, itemId] = [randomUUID(), await inventory.addItem({ grader: null, grade: null })];
  await inventory.db.insert(itemPhotos).values({ id, itemId, kind: 'front', status: 'processing' });
  const make = () =>
    processPhoto({ pool: inventory.pool, storage, jobs: { send: async () => {} } }, id, signal);
  await storage.upload(
    `incoming/${id}`,
    new Uint8Array(await toJpeg(await cardPhoto)),
    'image/jpeg',
  );
  await make();
  const { checks } = await rowOf(id);
  expect(px(checks?.cut)).toEqual([1_196, 1_676]);
  const { cut, ...without } = checks ?? {};
  await inventory.db
    .update(itemPhotos)
    .set({ checks: without as PhotoChecks })
    .where(eq(itemPhotos.id, id));
  await run();
  expect(await cutOf(id)).toEqual(cut);

  // Somebody sets the corners on the picture of the card alone, which is wide.
  const corners: Corners = [
    [345, 345],
    [1_155, 345],
    [1_155, 900],
    [345, 900],
  ];
  await inventory.db
    .update(itemPhotos)
    .set({ status: 'processing', corners })
    .where(eq(itemPhotos.id, id));
  await make();
  expect(px(await cutOf(id))).toEqual([1_296, 925]);
});

it('says that it does not know, and leaves the picture alone', async () => {
  // The corners are others than those of the picture, as after a change whose picture could not be made.
  const wrong: Corners = [
    [100, 300],
    [1_400, 300],
    [1_400, 1_000],
    [100, 1_000],
  ];
  const ids = [
    await addOld('a card on the stage of now', { corners: wrong }),
    await addOld('a card on the stage of now', { originalType: null }),
    await addOld('a card on the stage of now'),
  ];
  await storage.remove([`photos/${ids[2]}/1-large.webp`]);
  const before = ids.map((id) => file(`photos/${id}/1-thumbnail.webp`));
  await run();
  expect(await Promise.all(ids.map(cutOf))).toEqual([null, null, null]);
  expect(ids.map((id) => file(`photos/${id}/1-thumbnail.webp`))).toEqual(before);
});

it('does not touch a whole photo, a box, or one that is being made', async () => {
  const ids = [
    await addOld('a card on the stage of now', {}, { cornerState: 'unsure' }),
    await addOld('a card on the stage of now', { checks: null }),
    await addOld('a card on the stage of now', { status: 'processing' }),
    await addOld('a card on the stage of now', { status: 'rejected', rendering: 0 }),
  ];
  const before = await Promise.all(ids.map(rowOf));
  await run();
  expect(await Promise.all(ids.map(rowOf))).toEqual(before);
});

it('leaves no file of a photo that is gone or made again in the meantime', async () => {
  const [gone, again] = [
    await addOld('a card on the stage of now'),
    await addOld('a card on the stage of now'),
  ];
  const slow: PhotoStorage = {
    ...storage,
    // Right after its picture was opened.
    upload: async (...input) => {
      const isGone = input[0].includes(gone);
      if (isGone) await inventory.db.delete(itemPhotos).where(eq(itemPhotos.id, gone));
      else
        await inventory.db.update(itemPhotos).set({ rendering: 2 }).where(eq(itemPhotos.id, again));
      await storage.remove([`photos/${isGone ? gone : again}/1-thumbnail.webp`]);
      await storage.upload(...input);
    },
  };
  await startWorker(slow)(signal);
  expect([...server.files.keys()].filter((key) => key.endsWith('-thumbnail.webp'))).toEqual([]);
  expect(await cutOf(again)).toBeUndefined();
});

it('goes on with the same photo when the storage was away', async () => {
  const ids = await Promise.all([1, 2, 3].map(() => addOld('a card on the stage of now')));
  let calls = 0;
  const away: PhotoStorage = {
    ...storage,
    download: async (key) => {
      calls += 1;
      if (calls === 3) throw new Error('The storage does not answer');
      return storage.download(key);
    },
  };
  const worker = startWorker(away);
  await expect(worker(signal)).rejects.toThrow('does not answer');
  const known = async () => (await Promise.all(ids.map(cutOf))).filter((cut) => cut).length;
  expect(await known()).toBe(1);
  await worker(signal);
  expect(await known()).toBe(3);
});

it('is not held up for ever by one that never works', async () => {
  const ids = await Promise.all([1, 2, 3].map(() => addOld('a card on the stage of now')));
  const bad = ids.toSorted()[1] ?? '';
  const broken: PhotoStorage = {
    ...storage,
    download: async (key) => {
      if (key.includes(bad)) throw new Error('The storage does not answer');
      return storage.download(key);
    },
  };
  const worker = startWorker(broken);
  await expect(worker(signal)).rejects.toThrow('does not answer');
  await worker(signal);
  const known = await Promise.all(
    ids.map(async (id) => [id === bad, (await cutOf(id)) !== undefined]),
  );
  // Nobody has written down that nothing is known of it, so the next start of the worker tries it again.
  expect(known.map(([isBad, isKnown]) => isBad !== isKnown)).toEqual([true, true, true]);
  await run();
  expect(await cutOf(bad)).toBeTruthy();
});

it('writes nothing down about a photo whose process has ended, because another try can work', async () => {
  const id = await addOld('a card on the stage of now');
  const before = await rowOf(id);
  const look = vi.spyOn(pictures, 'runLook');
  // All old photos are looked at right after an update, and then the machine can be short of memory: two tries for each run.
  for (let times = 0; times < 4; times += 1)
    look.mockRejectedValueOnce(new Error('The photo process ended with SIGKILL'));
  look.mockClear();
  const worker = startWorker();
  await expect(worker(signal)).rejects.toThrow('photo refused: failed');
  expect(look).toHaveBeenCalledTimes(2);
  expect(await rowOf(id)).toEqual(before);

  // It is the first of the next run. If the machine is still in trouble it waits for the next start of the worker.
  await worker(signal);
  expect(look).toHaveBeenCalledTimes(4);
  expect(await rowOf(id)).toEqual(before);
  await run();
  expect(px(await cutOf(id))).toEqual([1_196, 1_676]);
});

it('does not try a file again that cannot be opened', async () => {
  const id = await addOld('a card on the stage of now');
  await storage.upload(
    `photos/${id}/1-large.webp`,
    new Uint8Array(Buffer.from('no picture')),
    'image/webp',
  );
  const look = vi.spyOn(pictures, 'runLook').mockClear();
  await run();
  expect(look).toHaveBeenCalledTimes(1);
  expect(await cutOf(id)).toBeNull();
});
