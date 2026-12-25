// Sends a photo through the real local storage server and our photo job. The tests use a stand-in for the
// server (packages/providers/src/testing), so this shows that the two agree. Needs the containers of
// `npm run dev`. Cleans up after itself.
import { deepStrictEqual } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';

import { businessConfig, loadConfig } from '@app/config';
import { createDatabase, createPool, itemPhotos, items, sellerAccounts, users } from '@app/db';
import { photoKeys, uploadKey } from '@app/domain';
import { createSupabaseStorage } from '@app/providers';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';

import { processPhoto, removePhotos } from '../src/photos/process.ts';

const config = loadConfig(process.env);
const isLocalDatabase = config.database.tls === false; // TLS is used with every other machine
if (!config.isLocal || !isLocalDatabase || !config.storage.url.startsWith('http://127.0.0.1:')) {
  throw new Error('This creates and deletes data, so it only runs on local servers.');
}
const { uploadBytes } = businessConfig.photos;
const storage = createSupabaseStorage({ ...config.storage, maxBytes: uploadBytes });
const pool = createPool(config.database, {
  applicationName: 'check-photos',
  onConnectionError: (code) => process.stderr.write(`${code}\n`),
});
const db = createDatabase(pool);

const [userId, sellerId, itemId, photoId, bombId] = Array.from({ length: 5 }, () =>
  randomUUID(),
) as [string, string, string, string, string];
const jobs = { send: async () => {} };
const signal = new AbortController().signal;
const put = async (link: string, body: Uint8Array<ArrayBuffer>, headers = {}) =>
  (
    await fetch(link, {
      method: 'PUT',
      body,
      headers: { 'content-type': 'image/jpeg', ...headers },
    })
  ).status;

try {
  await storage.prepare();
  await storage.prepare(); // again is fine
  deepStrictEqual(await storage.findProblems(), []);

  await db.insert(users).values({
    id: userId,
    handle: `check_${userId.slice(0, 8)}`,
    displayName: 'Check',
    ageConfirmed: businessConfig.minimumAge,
    ageConfirmedAt: new Date(),
  });
  await db.insert(sellerAccounts).values({ id: sellerId, ownerUserId: userId });
  await db.insert(items).values({ id: itemId, sellerId, grader: 'PSA', certNumber: '00000001' });
  const row = { itemId, kind: 'other', status: 'processing' } as const;
  await db.insert(itemPhotos).values([photoId, bombId].map((id) => ({ id, ...row })));

  const create = { width: 900, height: 1_200, channels: 3, background: '#804020' } as const;
  const photo = new Uint8Array(await sharp({ create }).jpeg().toBuffer());
  const link = await storage.createUploadLink(uploadKey(photoId));
  deepStrictEqual([await put(link, photo), await put(link, photo)], [200, 400]); // only once
  const tooLarge = await storage.createUploadLink(uploadKey(randomUUID()));
  deepStrictEqual(await put(tooLarge, new Uint8Array(uploadBytes + 1)), 400);

  // The uploader says that the file is compressed, and it would unpack to 200 megabytes.
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(200_000_000)));
  const bombLink = await storage.createUploadLink(uploadKey(bombId));
  deepStrictEqual(await put(bombLink, bomb, { 'content-encoding': 'gzip' }), 200);

  for (const id of [photoId, bombId]) await processPhoto({ pool, storage, jobs }, id, signal);
  const states = await db
    .select({ id: itemPhotos.id, status: itemPhotos.status, problem: itemPhotos.problem })
    .from(itemPhotos)
    .where(eq(itemPhotos.itemId, itemId));
  deepStrictEqual(
    states.toSorted((a, b) => a.status.localeCompare(b.status)),
    [
      { id: photoId, status: 'ready', problem: null },
      { id: bombId, status: 'rejected', problem: 'too_large' },
    ],
  );
  const { folder, large } = photoKeys(photoId, 1);
  deepStrictEqual((await storage.list(folder, 10)).length, 2);
  deepStrictEqual(await storage.download(uploadKey(photoId)), undefined);

  const view = (await storage.createViewLinks([large, 'photos/none'], 60)).get(large) ?? '';
  const seen = await fetch(view);
  deepStrictEqual([seen.status, seen.headers.get('content-type')], [200, 'image/webp']);
  deepStrictEqual((await fetch(`${view.slice(0, -5)}xxxxx`)).status, 400); // a changed link
  await removePhotos(storage, [photoId]);
  deepStrictEqual((await fetch(view)).status, 400);

  process.stdout.write('Upload, pictures, links and clean-up: the real storage server works.\n');
} finally {
  await removePhotos(storage, [photoId, bombId]);
  await db.delete(items).where(eq(items.id, itemId));
  await db.delete(sellerAccounts).where(eq(sellerAccounts.id, sellerId));
  await db.delete(users).where(eq(users.id, userId));
  await pool.end();
}
