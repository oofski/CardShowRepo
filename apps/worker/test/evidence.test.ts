import { randomUUID } from 'node:crypto';

import { disputeEvidence } from '@app/db';
import { sendTestJob } from '@app/db/testing';
import { createLogger } from '@app/observability';
import { createSupabaseStorage, type PhotoStorage } from '@app/providers';
import { createFakePayments, type FakeStorage, startFakeStorage } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import { processEvidence } from '../src/evidence.ts';
import { cleanPhotos } from '../src/photos/process.ts';
import * as pictures from '../src/photos/run.ts';
import { startWorker } from '../src/worker.ts';
import { jpegBlock, phoneExif } from './photo-fixtures.ts';
import { photograph, psaLabel, slab, toJpeg } from './slab/draw.ts';
import { addSale } from './test-sales.ts';
import { startTestInventory, type TestInventory } from './test-worker.ts';

vi.mock(import('../src/photos/run.ts'), { spy: true });

let inventory: TestInventory;
let server: FakeStorage;
let storage: PhotoStorage;
/** As a phone takes it, with the place where it was. */
let photo: Uint8Array<ArrayBuffer>;
let sale: Awaited<ReturnType<typeof addSale>>;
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
  const jpeg = await sharp({ create }).jpeg().toBuffer();
  const exif = jpegBlock(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), phoneExif(1)]));
  photo = new Uint8Array(Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]));
  sale = await addSale(inventory, { state: 'delivered', dueIn: 60 });
});
beforeEach(async () => {
  server.files.clear();
  server.mode = 'ok';
  await inventory.db.delete(disputeEvidence);
});
afterAll(async () => {
  await server.close();
  await inventory.close();
});

const process = (evidenceId: string) =>
  processEvidence({ pool: inventory.pool, storage }, evidenceId, new AbortController().signal);
const files = () => [...server.files.keys()].toSorted();
const rowOf = async (id: string) =>
  (await inventory.db.select().from(disputeEvidence).where(eq(disputeEvidence.id, id)))[0];
async function upload(
  values: Partial<typeof disputeEvidence.$inferInsert> = {},
  file: Uint8Array<ArrayBuffer> | null = photo,
): Promise<string> {
  const id = randomUUID();
  const mine = { saleId: sale.saleId, userId: sale.buyerId, side: 'buyer' } as const;
  await inventory.db
    .insert(disputeEvidence)
    .values({ id, ...mine, status: 'processing', ...values });
  if (file !== null) await storage.upload(`incoming/${id}`, file, 'image/jpeg');
  return id;
}
const picturesOf = (id: string) => [`photos/${id}/1-large.webp`, `photos/${id}/1-thumbnail.webp`];

describe('a photo for a dispute', () => {
  it('becomes two clean pictures, and nothing else of the upload is left', async () => {
    expect((await sharp(photo).metadata()).exif?.length).toBeGreaterThan(100);
    const id = await upload();
    await process(id);
    expect(files()).toEqual(picturesOf(id));
    expect(await rowOf(id)).toMatchObject({ status: 'ready', problem: null });
    for (const file of server.files.values()) {
      const { exif, xmp, iptc, format } = await sharp(file.body).metadata();
      expect([exif, xmp, iptc, format]).toEqual([undefined, undefined, undefined, 'webp']);
      expect(file.body.includes('SECRET')).toBe(false); // see phoneExif()
    }
    // The same job again changes nothing.
    const [row, stored] = [await rowOf(id), files()];
    await process(id);
    expect([await rowOf(id), files()]).toEqual([row, stored]);
  });

  it('of a slab shows the whole photo, and never a studio picture', async () => {
    const slabPhoto = await toJpeg(await photograph(slab(345, 330, psaLabel('84512277'))));
    const id = await upload({}, new Uint8Array(slabPhoto));
    await process(id);
    const large = server.files.get(picturesOf(id)[0] ?? '')?.body;
    const [before, after] = [await sharp(slabPhoto).metadata(), await sharp(large).metadata()];
    expect(after.width / after.height).toBeCloseTo(before.width / before.height, 2);
    expect(files()).toEqual(picturesOf(id)); // no original, because it is not made again
  });

  it.each<[string, Uint8Array<ArrayBuffer> | null, string]>([
    ['is not there', null, 'missing'],
    ['is no picture', new Uint8Array(Buffer.from('<script>alert(1)</script>')), 'unsupported_type'],
  ])('is rejected when it %s', async (_, file, problem) => {
    const id = await upload({}, file);
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'rejected', problem });
    expect(files()).toEqual([]);
  });

  it('waits when the storage does not answer', async () => {
    const id = await upload();
    server.mode = 'down';
    await expect(process(id)).rejects.toThrow('Supabase Storage');
    expect(await rowOf(id)).toMatchObject({ status: 'processing' });
    server.mode = 'ok';
    await process(id);
    expect(await rowOf(id)).toMatchObject({ status: 'ready' });
  });

  it('can be made twice at the same moment', async () => {
    const id = await upload();
    await Promise.all([process(id), process(id)]);
    expect(await rowOf(id)).toMatchObject({ status: 'ready', problem: null });
    expect(files()).toEqual(picturesOf(id));
  });

  it('is blamed when its process ends by itself twice', async () => {
    const id = await upload();
    const run = vi.spyOn(pictures, 'runPictures').mockRejectedValue(new Error('SIGSEGV'));
    await process(id);
    expect(run).toHaveBeenCalledTimes(2);
    run.mockRestore();
    expect(await rowOf(id)).toMatchObject({ status: 'rejected', problem: 'failed' });
  });

  it('is made by the job', async () => {
    const worker = await startWorker({
      database: inventory.database.config,
      logger: createLogger({ service: 'worker', level: 'silent', rawErrorMessages: false }),
      reportError: () => {},
      graders: [],
      notifiers: [],
      payments: createFakePayments().provider,
      storage,
    });
    const id = await upload();
    await sendTestJob(inventory.database, 'evidence.process', { evidenceId: id });
    await expect.poll(async () => (await rowOf(id))?.status, { timeout: 8_000 }).toBe('ready');
    await worker.stop(1_000);
  });
});

describe('cleaning up', () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000);
  const clean = () => cleanPhotos({ pool: inventory.pool, storage });
  const makeOld = (...ids: string[]) => {
    for (const id of ids) {
      const file = server.files.get(`incoming/${id}`);
      if (file !== undefined) file.createdAt = ago(4);
    }
  };

  it('never takes an upload that still waits for a worker', async () => {
    const id = await upload({ updatedAt: ago(4) });
    makeOld(id);
    await sendTestJob(inventory.database, 'evidence.process', { evidenceId: id });
    await clean();
    expect(files()).toEqual([`incoming/${id}`]);
    expect(await rowOf(id)).toMatchObject({ status: 'processing' });
  });

  it('forgets uploads that nobody finished, and gives up on one without a job', async () => {
    const [waiting, recent] = [
      await upload({ status: 'waiting', updatedAt: ago(4) }),
      await upload({ status: 'waiting' }),
    ];
    const stuck = await upload({ updatedAt: ago(1) });
    await storage.upload(`photos/${stuck}/1-large.webp`, photo, 'image/webp'); // of a try that failed
    const ready = await upload({ status: 'ready', updatedAt: ago(1_000) }, null);
    makeOld(waiting);
    await clean();
    expect(await rowOf(waiting)).toBeUndefined();
    expect(await rowOf(stuck)).toMatchObject({ status: 'rejected', problem: 'failed' });
    expect([(await rowOf(recent))?.status, (await rowOf(ready))?.status]).toEqual([
      'waiting',
      'ready',
    ]);
    expect(files()).toEqual([`incoming/${recent}`]);
  });
});
