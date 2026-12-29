import { auditLog, itemPhotos, items, sealedProducts, users } from '@app/db';
import type { Corners, FoundNumber, PhotoChecks } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => {
  api.storage.mode = 'ok';
  api.reportError.mockClear();
});
afterAll(() => api.close());

type Response = Awaited<ReturnType<TestApi['call']>>;
interface PhotoBody {
  id: string;
  status: string;
  links: { large: string; thumbnail: string; original: string | null } | null;
}
const errorOf = (response: Response) => [
  response.statusCode,
  response.json<{ error: { code: string } }>().error.code,
];

/** A seller who may sell online, with one item that is not published. */
async function createScene(slab = {}): Promise<{ owner: Person; itemId: string }> {
  const owner = await api.addPerson();
  await api.db.update(users).set({ verificationLevel: 2 }).where(eq(users.id, owner.id));
  const sellerId = await api.addSeller(owner);
  return { owner, itemId: await api.addItem(sellerId, { ships: true, ...slab }) };
}
const SLAB = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
const request = (who: Person, itemId: string, body = {}) =>
  api.call(who, 'POST', `/v1/items/${itemId}/photos`, {
    kind: 'front',
    contentType: 'image/jpeg',
    bytes: 1_000,
    ...body,
  });
const jobsFor = (id: string) =>
  api.database.query(`select name, data from pgboss.job where data::text like $1`, [`%${id}%`]);
const publish = (who: Person, itemId: string, version: number) =>
  api.call(who, 'PATCH', `/v1/items/${itemId}`, { version, visibility: 'live' });

describe('adding a photo', () => {
  it('gives a link for one upload, and starts one job when it is done', async () => {
    const { owner, itemId } = await createScene();
    const response = await request(owner, itemId);
    expect(response.statusCode).toBe(201);
    const { photo, upload } = response.json<{
      photo: PhotoBody;
      upload: { method: string; url: string; headers: Record<string, string> };
    }>();
    expect(photo).toMatchObject({ status: 'waiting', links: null });
    const sent = await fetch(upload.url, {
      method: upload.method,
      headers: upload.headers,
      body: 'a picture',
    });
    expect(sent.status).toBe(200);
    expect([...api.storage.files.keys()]).toContain(`incoming/${photo.id}`);

    const url = `/v1/items/${itemId}/photos/${photo.id}/uploaded`;
    const answers = await Promise.all([1, 2, 3].map(() => api.call(owner, 'POST', url, {})));
    for (const answer of answers) expect(answer.json()).toMatchObject({ status: 'processing' });
    expect(await jobsFor(photo.id)).toEqual([
      { name: 'photos.process', data: { photoId: photo.id } },
    ]);
  });

  it.each([
    ['an HEIC file', { contentType: 'image/heic' }],
    ['a file that is not made smaller', { bytes: 3_000_000 }],
    ['another kind', { kind: 'side' }],
  ])('refuses %s', async (_, body) => {
    const { owner, itemId } = await createScene();
    expect((await request(owner, itemId, body)).statusCode).toBe(400);
  });

  it('stops at ten, without those that were rejected', async () => {
    const { owner, itemId } = await createScene();
    const other = { kind: 'other' };
    await api.addPhoto(itemId, { kind: 'other', status: 'rejected', rendering: 0 });
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => request(owner, itemId, other)),
    );
    expect(answers.filter((answer) => answer.statusCode === 201)).toHaveLength(10);
    expect(errorOf(await request(owner, itemId, other))).toEqual([409, 'too_many_photos']);
  });

  it('is over once the item is reserved', async () => {
    const { owner, itemId } = await createScene();
    await api.holdItem(itemId);
    expect(errorOf(await request(owner, itemId))).toEqual([409, 'not_available']);
  });
});

describe('selling online', () => {
  it('needs a front that is finished, and keeps it', async () => {
    const { owner, itemId } = await createScene();
    await api.addPhoto(itemId, { kind: 'back' });
    await api.addPhoto(itemId, { status: 'processing', rendering: 0 });
    expect(errorOf(await publish(owner, itemId, 1))).toEqual([409, 'photo_required']);
    const front = await api.addPhoto(itemId);
    expect((await publish(owner, itemId, 1)).statusCode).toBe(200);

    const url = `/v1/items/${itemId}/photos/${front}`;
    expect(errorOf(await api.call(owner, 'DELETE', url))).toEqual([409, 'photo_required']);
    await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 2, visibility: 'teaser' });
    expect((await api.call(owner, 'DELETE', url)).statusCode).toBe(204);
    expect(await jobsFor(front)).toEqual([{ name: 'photos.remove', data: { photoIds: [front] } }]);
  });
});

describe('looking at photos', () => {
  it('goes through links that only the seller gets', async () => {
    const { owner, itemId } = await createScene();
    const id = await api.addPhoto(itemId, { rendering: 3, originalType: 'image/jpeg' });
    for (const name of ['original', '3-large.webp', '3-thumbnail.webp']) {
      const file = { body: Buffer.from(name), contentType: 'image/webp', createdAt: new Date() };
      api.storage.files.set(`photos/${id}/${name}`, file);
    }
    const item = await api.call(owner, 'GET', `/v1/items/${itemId}`);
    const [photo] = item.json<{ photos: PhotoBody[] }>().photos;
    const read = async (link: string | null | undefined) => (await fetch(link ?? '')).text();
    expect(await read(photo?.links?.large)).toBe('3-large.webp');
    expect(await read(photo?.links?.thumbnail)).toBe('3-thumbnail.webp');
    expect(await read(photo?.links?.original)).toBe('original');
    const stranger = await api.addPerson();
    await api.addSeller(stranger);
    expect((await api.call(stranger, 'GET', `/v1/items/${itemId}`)).statusCode).toBe(404);
  });

  it('is not possible while the storage is down, but the inventory still works', async () => {
    const { owner, itemId } = await createScene();
    await api.addPhoto(itemId);
    api.storage.mode = 'down';
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({ items: [{ id: itemId, photos: [{ links: null }] }] });
    expect(api.reportError).toHaveBeenCalledOnce();
    for (let index = 0; index < 11; index += 1) {
      expect(errorOf(await request(owner, itemId))).toEqual([503, 'unavailable']);
    }
    // These tries have not used up the places of the item.
    api.storage.mode = 'ok';
    expect((await request(owner, itemId)).statusCode).toBe(201);
  });
});

describe('the studio picture of a slab', () => {
  const corners = [
    [10, 10],
    [90, 12],
    [88, 170],
    [9, 168],
  ];

  it('is made again with other corners, and the old one stays until then', async () => {
    const { owner, itemId } = await createScene(SLAB);
    const id = await api.addPhoto(itemId, { originalType: 'image/jpeg' });
    const url = `/v1/items/${itemId}/photos/${id}`;
    const response = await api.call(owner, 'PATCH', url, { corners });
    expect(response.json()).toMatchObject({ status: 'processing', corners });
    const [photo] = await api.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
    expect(photo).toMatchObject({ rendering: 1, settings: null });
    expect(await jobsFor(id)).toHaveLength(1);
    // One change at a time.
    expect(errorOf(await api.call(owner, 'PATCH', url, { corners: null }))).toEqual([
      409,
      'photo_busy',
    ]);
  });

  it('is looked for again only when someone asks for it', async () => {
    const { owner, itemId } = await createScene(SLAB);
    const found = {
      cornerState: 'found',
      foundCorners: corners as unknown as Corners,
      warnings: [],
      measured: null,
      numbers: [],
    } satisfies PhotoChecks;
    const checksAfter = async (change: object) => {
      const id = await api.addPhoto(itemId, {
        kind: 'other',
        originalType: 'image/jpeg',
        checks: found,
      });
      await api.call(owner, 'PATCH', `/v1/items/${itemId}/photos/${id}`, { ...change });
      const [photo] = await api.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
      return photo?.checks?.foundCorners;
    };
    expect(await checksAfter({ settings: { backdrop: 'white' } })).toEqual(corners);
    expect(await checksAfter({ corners: null })).toBeNull();
  });

  it('never keeps the inventory from loading, whatever was found', async () => {
    const { owner, itemId } = await createScene(SLAB);
    const outside: Corners = [
      [312, -55],
      [1717, 262],
      [1473, 2381],
      [32, 12_382],
    ];
    const checks = {
      cornerState: 'unsure',
      foundCorners: outside,
      warnings: [],
      measured: null,
    } as const;
    await api.addPhoto(itemId, { checks: { ...checks, warnings: [], numbers: [] } });
    const list = await api.call(owner, 'GET', '/v1/items');
    expect(list.json()).toMatchObject({
      items: [{ photos: [{ checks: { foundCorners: outside } }] }],
    });
  });

  it('is there for a card without a case too, but not for a sealed box', async () => {
    const { owner, itemId } = await createScene();
    const id = await api.addPhoto(itemId, { originalType: 'image/jpeg' });
    const url = `/v1/items/${itemId}/photos/${id}`;
    const changed = await api.call(owner, 'PATCH', url, { corners });
    expect([changed.statusCode, changed.json()]).toEqual([
      200,
      expect.objectContaining({ status: 'processing', corners }),
    ]);

    const [box] = await api.db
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
    await api.db
      .update(items)
      .set({ cardId: null, sealedProductId: box?.id })
      .where(eq(items.id, itemId));
    await api.db.update(itemPhotos).set({ status: 'ready' }).where(eq(itemPhotos.id, id));
    expect(errorOf(await api.call(owner, 'PATCH', url, { corners }))).toEqual([409, 'not_a_slab']);
  });

  it('does not exist for other photos', async () => {
    const { owner, itemId } = await createScene(SLAB);
    const url = `/v1/items/${itemId}/photos/${await api.addPhoto(itemId)}`;
    expect(errorOf(await api.call(owner, 'PATCH', url, { corners }))).toEqual([409, 'not_a_slab']);
    expect((await api.call(owner, 'PATCH', url, {})).statusCode).toBe(400);
  });
});

describe('the picture on white for other stores', () => {
  const found: PhotoChecks = {
    cornerState: 'found',
    foundCorners: [
      [10, 10],
      [90, 12],
      [88, 170],
      [9, 168],
    ],
    warnings: [],
    measured: null,
    numbers: [],
  };
  const STUDIO = { originalType: 'image/jpeg', checks: found };
  const askFor = (who: Person, itemId: string, photoId: string) =>
    api.call(who, 'POST', `/v1/items/${itemId}/photos/${photoId}/white`);
  const whiteJobs = async (id: string) =>
    (await jobsFor(id)).filter(({ name }) => name === 'photos.white');

  it('is made once, however often somebody asks, and then there is a link to it', async () => {
    const { owner, itemId } = await createScene(SLAB);
    const id = await api.addPhoto(itemId, { ...STUDIO, rendering: 3 });
    const [before] = await api.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
    const answers = await Promise.all([1, 2, 3].map(() => askFor(owner, itemId, id)));
    for (const answer of [...answers, await askFor(owner, itemId, id)]) {
      expect([answer.statusCode, answer.json()]).toEqual([202, { state: 'making' }]);
    }
    expect(await whiteJobs(id)).toEqual([{ name: 'photos.white', data: { photoId: id } }]);
    // One of an earlier picture does not count.
    const file = { body: Buffer.from('white'), contentType: 'image/jpeg', createdAt: new Date() };
    api.storage.files.set(`white/${id}-2.jpg`, file);
    expect((await askFor(owner, itemId, id)).statusCode).toBe(202);

    api.storage.files.set(`white/${id}-3.jpg`, file);
    const ready = await askFor(owner, itemId, id);
    expect([ready.statusCode, ready.json()]).toEqual([
      200,
      { state: 'ready', url: expect.stringContaining(`white/${id}-3.jpg`) as string },
    ]);
    expect(await (await fetch(ready.json<{ url: string }>().url)).text()).toBe('white');

    // The storage forgets it after some hours, and a link to it must not come back from our memory.
    api.storage.files.delete(`white/${id}-3.jpg`);
    await api.database.query(`delete from pgboss.job where name = 'photos.white'`);
    expect((await askFor(owner, itemId, id)).statusCode).toBe(202);
    expect(await whiteJobs(id)).toHaveLength(1);
    const [after] = await api.db.select().from(itemPhotos).where(eq(itemPhotos.id, id));
    expect(after).toEqual(before);
  });

  it('of somebody who asks for many lets the first ones of others pass', async () => {
    const [many, few] = [await createScene(), await createScene()];
    const [item] = await api.db.select().from(items).where(eq(items.id, many.itemId));

    const asked: string[] = [];
    for (let count = 0; count < 12; count += 1) {
      const itemId = await api.addItem(item?.sellerId ?? '');
      const id = await api.addPhoto(itemId, STUDIO);
      expect((await askFor(many.owner, itemId, id)).statusCode).toBe(202);
      asked.push(id);
    }
    const first = await api.addPhoto(few.itemId, STUDIO);
    await askFor(few.owner, few.itemId, first);
    const inTurn = await api.database.query(
      `select data ->> 'photoId' as id from pgboss.job where data ->> 'photoId' = any($1)
         order by priority desc, created_on`,
      [[...asked, first]],
    );
    // The first ten photos of everybody come before the eleventh of anybody.
    expect(inTurn.map(({ id }) => id)).toEqual([...asked.slice(0, 10), first, ...asked.slice(10)]);
  });

  it('is there for a card on hold too, whose photos nobody can change', async () => {
    const { owner, itemId } = await createScene();
    const id = await api.addPhoto(itemId, { ...STUDIO, kind: 'back', corners: found.foundCorners });
    await api.holdItem(itemId);
    expect((await askFor(owner, itemId, id)).statusCode).toBe(202);
  });

  it('needs a studio picture that is finished', async () => {
    const codeFor = async (values: Partial<typeof itemPhotos.$inferInsert>) => {
      const { owner, itemId } = await createScene();
      return errorOf(await askFor(owner, itemId, await api.addPhoto(itemId, values)));
    };
    expect(await codeFor({ ...STUDIO, status: 'processing' })).toEqual([409, 'photo_busy']);
    expect(await codeFor({ kind: 'other' })).toEqual([409, 'not_a_slab']);
    const unsure = { ...found, cornerState: 'unsure' as const };
    expect(await codeFor({ ...STUDIO, checks: unsure })).toEqual([409, 'no_studio_picture']);
    expect(await codeFor({ ...STUDIO, checks: null })).toEqual([409, 'no_studio_picture']);

    const { owner, itemId } = await createScene();
    const id = await api.addPhoto(itemId, STUDIO);
    const [box] = await api.db
      .insert(sealedProducts)
      .values({
        sport: 'baseball',
        brand: 'Topps',
        year: '2024',
        name: 'White',
        boxType: 'hobby_box',
        source: 'seller',
        searchWords: ['topps'],
      })
      .returning();
    await api.db
      .update(items)
      .set({ cardId: null, sealedProductId: box?.id })
      .where(eq(items.id, itemId));
    expect(errorOf(await askFor(owner, itemId, id))).toEqual([409, 'not_a_slab']);
    expect(await whiteJobs(id)).toEqual([]);
  });

  it('is nothing for strangers, and says so when the storage is down', async () => {
    const { owner, itemId } = await createScene();
    const id = await api.addPhoto(itemId, STUDIO);
    const stranger = await api.addPerson();
    const theirs = await api.addItem(await api.addSeller(stranger));
    expect(errorOf(await askFor(stranger, itemId, id))).toEqual([404, 'not_found']);
    expect(errorOf(await askFor(stranger, theirs, id))).toEqual([404, 'not_found']);
    api.storage.mode = 'down';
    expect(errorOf(await askFor(owner, itemId, id))).toEqual([503, 'unavailable']);
    expect(await whiteJobs(id)).toEqual([]);
  });
});

describe('the number in the photo of a slab', () => {
  const number = (certNumber: string, times = 1): FoundNumber => ({
    grader: null,
    number: certNumber,
    format: 'code_128',
    place: 'label',
    times,
  });
  const checksWith = (...numbers: FoundNumber[]): PhotoChecks => ({
    cornerState: 'found',
    foundCorners: null,
    warnings: [],
    measured: null,
    numbers,
  });
  async function createSlab(...numbers: FoundNumber[]) {
    const { owner, itemId } = await createScene(SLAB);
    const photoId = await api.addPhoto(itemId, {
      originalType: 'image/jpeg',
      checks: checksWith(...numbers),
    });
    const look = async () => {
      const response = await api.call(owner, 'GET', `/v1/items/${itemId}`);
      const { flags, photos } = response.json<{
        flags: string[];
        photos: { certCheck: string }[];
      }>();
      return [photos[0]?.certCheck, flags];
    };
    const confirm = (certNumber: string) =>
      api.call(owner, 'POST', `/v1/items/${itemId}/photos/${photoId}/confirm`, { certNumber });
    return { owner, itemId, photoId, look, confirm };
  }

  it('is compared with the item each time, because the item can change', async () => {
    const { owner, itemId, look, confirm } = await createSlab(number('84512277', 2));
    expect(await look()).toEqual(['match', []]);
    const slab = { grader: 'PSA', certNumber: '84512278', grade: '9' };
    await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 1, slab });
    expect(await look()).toEqual(['differs', ['photo_differs']]);
    // One tap must never turn another number into the right one.
    expect(errorOf(await confirm('84512278'))).toEqual([409, 'cert_differs']);
  });

  it('can be confirmed by a person when we cannot read it, for this number only', async () => {
    const { owner, itemId, photoId, look, confirm } = await createSlab();
    expect(await look()).toEqual(['unreadable', []]);
    expect(errorOf(await confirm('84512270'))).toEqual([409, 'version_conflict']);
    expect((await confirm('84512277')).json()).toMatchObject({
      id: photoId,
      certCheck: 'confirmed',
    });
    const log = await api.db.select().from(auditLog).where(eq(auditLog.entityId, itemId));
    expect(log).toMatchObject([
      { actorId: owner.id, action: 'item.cert_confirmed', after: { photoId } },
    ]);
    const slab = { grader: 'PSA', certNumber: '84512278', grade: '9' };
    await api.call(owner, 'PATCH', `/v1/items/${itemId}`, { version: 1, slab });
    expect(await look()).toEqual(['unreadable', []]);
  });

  it('is not looked for on other items', async () => {
    const { owner, itemId } = await createScene();
    const url = `/v1/items/${itemId}/photos/${await api.addPhoto(itemId)}/confirm`;
    const response = await api.call(owner, 'POST', url, { certNumber: '84512277' });
    expect(errorOf(response)).toEqual([409, 'version_conflict']);
    const item = await api.call(owner, 'GET', `/v1/items/${itemId}`);
    expect(item.json()).toMatchObject({ photos: [{ certCheck: null, checks: null }] });
  });
});

it('deletes the files with the item', async () => {
  const { owner, itemId } = await createScene();
  const ids = [await api.addPhoto(itemId), await api.addPhoto(itemId, { kind: 'back' })];
  expect((await api.call(owner, 'DELETE', `/v1/items/${itemId}`)).statusCode).toBe(204);
  const jobs = await jobsFor(ids[0] ?? '');
  expect(jobs).toMatchObject([{ name: 'photos.remove' }]);
  expect(jobs).toEqual(await jobsFor(ids[1] ?? ''));
  expect(await api.db.$count(itemPhotos, eq(itemPhotos.itemId, itemId))).toBe(0);
});
