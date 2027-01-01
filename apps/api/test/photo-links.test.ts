import { businessConfig } from '@app/config';
import { itemPhotos, items } from '@app/db';
import { photoKeys } from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  inject,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { makeLinks } from '../src/photo-links.ts';
import { type Person, startTestApi, type TestApi } from './test-api.ts';

const MINUTE = 60_000;

let api: TestApi;
let asked: MockInstance<typeof fetch>;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 10 });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  asked = vi.spyOn(globalThis, 'fetch');
});
afterEach(async () => {
  api.storage.mode = 'ok';
  // So that no test begins while nobody asks the storage, because it has failed.
  vi.setSystemTime(Date.now() + MINUTE);
  const { owner } = await addListing();
  await look(owner);
  vi.useRealTimers();
  vi.restoreAllMocks();
  api.reportError.mockClear();
});
afterAll(() => api.close());

interface Links {
  large: string;
  thumbnail: string;
  original?: string | null;
}

/** Files as the worker leaves them. */
async function addPhoto(itemId: string, rendering = 1): Promise<string> {
  const id = await api.addPhoto(itemId, { rendering, originalType: 'image/jpeg' });
  storeFiles(id, rendering);
  return id;
}
function storeFiles(id: string, rendering: number): void {
  const { large, thumbnail, original } = photoKeys(id, rendering);
  const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
  for (const key of [large, thumbnail, original]) api.storage.files.set(key, file);
}
async function addListing(): Promise<{ owner: Person; itemId: string; photoId: string }> {
  const owner = await api.addPerson();
  const itemId = await api.addItem(await api.addSeller(owner), { visibility: 'live' });
  return { owner, itemId, photoId: await addPhoto(itemId) };
}
const requests = () =>
  asked.mock.calls.filter(([url]) => typeof url === 'string' && url.includes('/object/sign/'))
    .length;
/** As everyone sees it. */
async function open(itemId: string) {
  const response = await api.call(undefined, 'GET', `/v1/listings/${itemId}`);
  expect(response.statusCode).toBe(200);
  return response.json<{ id: string; photo: Links | null; photos: Links[] }>();
}
/** As the seller sees their inventory. */
async function look(owner: Person) {
  const response = await api.call(owner, 'GET', '/v1/items');
  expect(response.statusCode).toBe(200);
  const [item] = response.json<{
    items: { photos: { kind: string; status: string; links: Links | null }[] }[];
  }>().items;
  return item?.photos ?? [];
}
async function timeOf<T>(work: () => Promise<T>): Promise<number> {
  const startedAt = performance.now();
  await work();
  return performance.now() - startedAt;
}

it('are the same for half of their time, so that a phone keeps the picture', async () => {
  const { itemId } = await addListing();
  const { photo } = await open(itemId);
  vi.setSystemTime(Date.now() + 29 * MINUTE);
  expect((await open(itemId)).photo).toEqual(photo);
  expect(requests()).toBe(1);
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  const later = (await open(itemId)).photo;
  expect(later?.large).not.toBe(photo?.large);
  expect((await fetch(photo?.large ?? '')).status).toBe(200); // the first one goes on for a while
  expect(businessConfig.photos.viewLinkMinutes).toBe(60);
});

it('are new for a new picture, and none is left for a photo that is replaced, deleted or taken down', async () => {
  const { owner, itemId, photoId } = await addListing();
  const first = (await open(itemId)).photo;
  storeFiles(photoId, 2);
  await api.db.update(itemPhotos).set({ rendering: 2 }).where(eq(itemPhotos.id, photoId));
  const second = (await open(itemId)).photo;
  expect(second?.large).toContain(`${photoId}/2-large`);

  // Another photo takes its place, as the worker does it.
  await api.db.delete(itemPhotos).where(eq(itemPhotos.id, photoId));
  const other = await addPhoto(itemId);
  const page = await open(itemId);
  expect(page.photos).toHaveLength(1);
  expect(page.photo?.large).toContain(other);

  await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, itemId));
  const [listing, search] = [
    await api.call(undefined, 'GET', `/v1/listings/${itemId}`),
    await api.call(undefined, 'GET', `/v1/listings?seller=${owner.handle}`),
  ];
  expect(listing.statusCode).toBe(404);
  expect(search.json()).toMatchObject({ listings: [] });
  const known = [first, second, page.photo].flatMap((links) => [links?.large, links?.thumbnail]);
  for (const link of known) expect(listing.body + search.body).not.toContain(link);
});

it('to what is around a slab go to its seller only, also when they were made before', async () => {
  const { owner, itemId } = await addListing();
  const original = (await look(owner))[0]?.links?.original;
  expect(original).toContain('/original?token=');
  const { photo, photos } = await open(itemId);
  expect(requests()).toBe(1); // the others are known
  expect(Object.keys(photo ?? {}).toSorted()).toEqual(['cut', 'large', 'thumbnail']);
  expect(JSON.stringify(photos)).not.toContain('original');
  const stranger = await api.addPerson();
  await api.addSeller(stranger);
  expect((await api.call(stranger, 'GET', `/v1/items/${itemId}`)).statusCode).toBe(404);
  expect(await look(stranger)).toEqual([]);
});

it('are forgotten when there are too many, the oldest first', async () => {
  const createViewLinks = vi.fn<PhotoStorage['createViewLinks']>((keys) =>
    Promise.resolve(new Map(keys.map((key) => [key, `link to ${key}`]))),
  );
  const storage = { ...api.photoStorage, createViewLinks };
  /** Whether the storage was asked for them. Each has two links. */
  const isAsked = async (from: number, to: number) => {
    createViewLinks.mockClear();
    const photos = Array.from({ length: to - from }, (_, index) => ({
      id: `photo-${from + index}`,
      rendering: 1,
      originalType: null,
    }));
    expect((await makeLinks(storage, photos, () => {})).size).toBe(to - from);
    return createViewLinks.mock.calls.length > 0;
  };
  await isAsked(0, 10_000);
  expect(await isAsked(0, 1)).toBe(false);
  await isAsked(10_000, 10_001);
  expect(await isAsked(1, 10_001)).toBe(false);
  expect(await isAsked(0, 1)).toBe(true);
});

it('show what is known while the storage is away, and it is asked once in five seconds', async () => {
  const [known, unknown] = [await addListing(), await addListing()];
  const { photo } = await open(known.itemId);
  api.storage.mode = 'down';
  for (let count = 0; count < 5; count += 1) {
    expect((await open(known.itemId)).photo).toEqual(photo);
    expect(await open(unknown.itemId)).toMatchObject({ id: unknown.itemId, photo: null });
  }
  expect(requests()).toBe(2);
  vi.setSystemTime(Date.now() + 5_001);
  await Promise.all(Array.from({ length: 5 }, () => open(unknown.itemId)));
  expect(requests()).toBe(3);
  expect(api.reportError).toHaveBeenCalledOnce(); // an outage is one problem

  api.storage.mode = 'ok';
  expect((await open(unknown.itemId)).photo).toBeNull();
  vi.setSystemTime(Date.now() + 5_001);
  expect((await open(unknown.itemId)).photo?.large).toContain(unknown.photoId);
});

it('hold up nobody for long when the storage never answers, and the seller still sees which photos there are', async () => {
  const { owner, itemId } = await addListing();
  api.storage.mode = 'silent';
  const answers = await Promise.all([
    timeOf(async () => {
      expect(await look(owner)).toMatchObject([{ kind: 'front', status: 'ready', links: null }]);
    }),
    timeOf(async () => {
      expect(await open(itemId)).toMatchObject({ id: itemId, photo: null, photos: [] });
    }),
  ]);
  expect(Math.max(...answers)).toBeLessThan(3_000);
  expect(await timeOf(() => open(itemId))).toBeLessThan(1_000);

  // Then one request finds out whether it is back, and the others do not wait for that.
  vi.setSystemTime(Date.now() + 5_001);
  const first = timeOf(() => open(itemId));
  await expect.poll(requests).toBe(3);
  expect(await timeOf(() => open(itemId))).toBeLessThan(1_000);
  expect(await first).toBeLessThan(3_000);
  expect(api.reportError).toHaveBeenCalledOnce();
});
