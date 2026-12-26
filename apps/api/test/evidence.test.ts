import { disputeEvidence } from '@app/db';
import { photoKeys } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf, dealTools, type SaleBody, times } from './test-deals.ts';

let api: TestApi;
let deals: ReturnType<typeof dealTools>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  deals = dealTools(api);
});
afterEach(() => {
  api.storage.mode = 'ok';
});
afterAll(() => api.close());

const add = (who: Person, saleId: string, body = {}) =>
  deals.post(who, `/sales/${saleId}/evidence`, {
    contentType: 'image/jpeg',
    bytes: 1_000,
    ...body,
  });
interface Added {
  photo: SaleBody['photos'][number];
  upload: { method: string; url: string; headers: Record<string, string> };
}
const photosOf = async (who: Person, saleId: string) => (await deals.look(who, saleId)).photos;
const countOf = (saleId: string) =>
  api.db.$count(disputeEvidence, eq(disputeEvidence.saleId, saleId));
/** What the worker leaves. */
async function finish(id: string) {
  await api.db.update(disputeEvidence).set({ status: 'ready' }).where(eq(disputeEvidence.id, id));
  const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
  const { large, thumbnail } = photoKeys(id, 1);
  for (const key of [large, thumbnail]) api.storage.files.set(key, file);
}

it('gives a link for one upload, and starts one job when it is done', async () => {
  const { buyer, saleId } = await deals.addDeal('delivered');
  const response = await add(buyer, saleId);
  expect([response.statusCode, response.headers['cache-control']]).toEqual([201, 'no-store']);
  const { photo, upload } = response.json<Added>();
  expect(photo).toMatchObject({ from: 'buyer', status: 'waiting', links: null });
  expect(response.body).not.toContain(buyer.id);
  const { method, headers } = upload;
  expect((await fetch(upload.url, { method, headers, body: 'a picture' })).status).toBe(200);
  expect([...api.storage.files.keys()]).toContain(`incoming/${photo.id}`);

  const path = `/sales/${saleId}/evidence/${photo.id}/uploaded`;
  const answers = await times(4, () => deals.post(buyer, path));
  for (const answer of answers) {
    expect([answer.statusCode, answer.json<Added['photo']>().status]).toEqual([200, 'processing']);
  }
  const jobs = await api.database.query(
    `select name, data from pgboss.job where data::text like $1`,
    [`%${photo.id}%`],
  );
  expect(jobs).toEqual([{ name: 'evidence.process', data: { evidenceId: photo.id } }]);
});

it('counts only when the file has arrived', async () => {
  const { buyer, saleId } = await deals.addDeal('delivered');
  const { photo, upload } = (await add(buyer, saleId)).json<Added>();
  const uploaded = () => deals.post(buyer, `/sales/${saleId}/evidence/${photo.id}/uploaded`);
  const report = () => deals.post(buyer, `/sales/${saleId}/dispute`, { reason: 'fake', note: 'x' });
  expect(codeOf(await uploaded())).toBe('409 not_uploaded');
  expect(codeOf(await report())).toBe('409 photo_required');
  expect(await photosOf(buyer, saleId)).toMatchObject([{ status: 'waiting' }]);

  const { method, headers } = upload;
  await fetch(upload.url, { method, headers, body: 'a picture' });
  api.storage.mode = 'down';
  expect(codeOf(await uploaded())).toBe('503 unavailable');
  api.storage.mode = 'ok';
  expect(codeOf(await uploaded())).toBe('200');
  // The worker takes the file away. The same request again after a lost answer is still right.
  await finish(photo.id);
  api.storage.files.delete(`incoming/${photo.id}`);
  expect((await uploaded()).json()).toMatchObject({ status: 'ready' });
  expect(codeOf(await report())).toBe('201');
});

it('stops at ten for each side, without those that were rejected, also all at once', async () => {
  const { buyer, owner, staff, saleId } = await deals.addDeal('shipped');
  await deals.addPhotoOf({ saleId }, buyer, { status: 'rejected' });
  const codes = (await times(14, () => add(buyer, saleId))).map(codeOf).toSorted();
  expect(codes).toEqual([
    ...Array.from({ length: 10 }, () => '201'),
    ...Array.from({ length: 4 }, () => '409 too_many_photos'),
  ]);
  // The seller has ten of their own, for everyone who works there together.
  await times(9, () => add(owner, saleId));
  expect(codeOf(await add(staff, saleId))).toBe('201');
  expect(codeOf(await add(owner, saleId))).toBe('409 too_many_photos');
  expect(await countOf(saleId)).toBe(21);
});

it('is finished only by whoever began it', async () => {
  const deal = await deals.addDeal('delivered');
  const { photo } = (await add(deal.buyer, deal.saleId)).json<Added>();
  const uploaded = (who: Person, saleId = deal.saleId) =>
    deals.post(who, `/sales/${saleId}/evidence/${photo.id}/uploaded`);
  expect(codeOf(await uploaded(deal.owner))).toBe('404 not_found');
  // Of the same person, but not of this sale.
  const other = await deals.addDeal('delivered', { buyerId: deal.buyer.id });
  expect(codeOf(await uploaded(deal.buyer, other.saleId))).toBe('404 not_found');
  expect(codeOf(await uploaded(await api.addPerson()))).toBe('404 not_found');
  expect((await photosOf(deal.buyer, deal.saleId))[0]?.status).toBe('waiting');
});

it('is seen by the other side once there is a dispute, and by nobody when the sale is over', async () => {
  const { buyer, owner, staff, saleId } = await deals.addDeal('delivered');
  const { photo } = (await add(buyer, saleId)).json<Added>();
  await finish(photo.id);
  const [mine] = await photosOf(buyer, saleId);
  for (const link of [mine?.links?.large, mine?.links?.thumbnail]) expect(link).toContain(photo.id);
  for (const who of [owner, staff]) expect(await photosOf(who, saleId)).toEqual([]);

  await deals.post(buyer, `/sales/${saleId}/dispute`, { reason: 'fake', note: 'x' });
  await add(buyer, saleId); // one that nobody has checked yet
  for (const who of [owner, staff]) {
    const shown = await photosOf(who, saleId);
    expect(shown).toMatchObject([{ id: photo.id, from: 'buyer', status: 'ready' }]);
    expect(shown[0]?.links?.large).toContain(photo.id);
  }
  expect(await photosOf(buyer, saleId)).toHaveLength(2);

  const disputeId = (await deals.look(owner, saleId)).dispute?.id;
  await deals.post(owner, `/disputes/${disputeId}/answer`, { answer: 'refund' });
  for (const who of [buyer, owner]) expect(await photosOf(who, saleId)).toEqual([]);
  expect(codeOf(await add(buyer, saleId))).toBe('409 sale_over');
});

it('is not taken for a sale that is over, also when the upload began before', async () => {
  const { buyer, saleId } = await deals.addDeal('completed');
  expect(codeOf(await add(buyer, saleId))).toBe('409 sale_over');
  const id = await deals.addPhotoOf({ saleId }, buyer, { status: 'waiting' });
  const path = `/sales/${saleId}/evidence/${id}/uploaded`;
  expect(codeOf(await deals.post(buyer, path))).toBe('409 sale_over');
});

it.each([
  ['an HEIC file', { contentType: 'image/heic' }],
  ['a page', { contentType: 'text/html' }],
  ['a file that is too large', { bytes: 3_000_000 }],
])('refuses %s', async (_, body) => {
  const { buyer, saleId } = await deals.addDeal('delivered');
  expect(codeOf(await add(buyer, saleId, body))).toBe('400 invalid_request');
});

it('takes no place while the storage is down, and the sale still loads', async () => {
  const { buyer, saleId } = await deals.addDeal('delivered');
  await finish(await deals.addPhotoOf({ saleId }, buyer));
  api.storage.mode = 'down';
  expect(codeOf(await add(buyer, saleId))).toBe('503 unavailable');
  expect(await countOf(saleId)).toBe(1);
  expect(await photosOf(buyer, saleId)).toMatchObject([{ status: 'ready', links: null }]);
});
