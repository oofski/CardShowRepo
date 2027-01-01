import { itemPhotos, items } from '@app/db';
import { type Cut, type PhotoChecks, photoKeys } from '@app/domain';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

import { type Person, startTestApi, type TestApi } from './test-api.ts';

// Where the card is on its picture (D82): the same in every answer that has a photo, and never without the photo itself.

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterAll(() => api.close());

const CUT: Cut = {
  shape: 'slab',
  left: 0.08472,
  top: 0.05091,
  width: 0.83056,
  height: 0.89818,
  aspect: 0.60526,
  radius: 0.0368,
};
const CHECKS: PhotoChecks = {
  cornerState: 'found',
  foundCorners: null,
  warnings: [],
  measured: { width: 1_234.5, blur: null, labelGlare: 0, cardGlare: 0 },
  numbers: [],
};
const SLAB = { grader: 'PSA', grade: '10', certNumber: '84512277' } as const;

/** A shop at a show that is on, and a published slab with a front, a back and one more photo. */
async function createScene(
  checks: typeof itemPhotos.$inferInsert.checks = { ...CHECKS, cut: CUT },
) {
  const owner = await api.addPerson({}, { displayName: 'The Shop' });
  const sellerId = await api.addSeller(owner);
  const itemId = await api.addItem(sellerId, { ...SLAB, visibility: 'live', priceCents: 5_000 });
  const startsAt = new Date(Date.now() - 60 * 60_000);
  const showId = await api.addShow({ startsAt, endsAt: new Date(Date.now() + 5 * 60 * 60_000) });
  await api.addBooth(showId, sellerId, { status: 'confirmed', showAgrees: true });
  const front = await addPhoto(itemId, { checks });
  await addPhoto(itemId, { kind: 'back', checks });
  await addPhoto(itemId, { kind: 'other' });
  return { owner, sellerId, itemId, front, showId };
}
async function addPhoto(itemId: string, values: Partial<typeof itemPhotos.$inferInsert>) {
  const id = await api.addPhoto(itemId, { originalType: 'image/jpeg', ...values });
  const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
  const { large, thumbnail, original } = photoKeys(id, 1);
  for (const key of [large, thumbnail, original]) api.storage.files.set(key, file);
  return id;
}
async function ask(who: Person | undefined, path: string): Promise<unknown> {
  const response = await api.call(who, 'GET', `/v1${path}`);
  expect([path, response.statusCode]).toEqual([path, 200]);
  return response.json();
}
/** Every object in an answer that has a photo, wherever it stands: the link, and what it says about the card. */
function photosIn(answer: unknown): { link: string; cut: unknown }[] {
  if (Array.isArray(answer)) return answer.flatMap(photosIn);
  if (typeof answer !== 'object' || answer === null) return [];
  const { thumbnail, cut, photo, photoCut, links, ...rest } = answer as Record<string, unknown>;
  const own =
    typeof thumbnail === 'string'
      ? [{ link: thumbnail, cut }]
      : typeof photo === 'string'
        ? [{ link: photo, cut: photoCut }]
        : [];
  const inLinks =
    typeof links === 'object' && links !== null && 'thumbnail' in links
      ? [{ link: String(links.thumbnail), cut }]
      : [];
  return [
    ...own,
    ...inLinks,
    ...photosIn(typeof photo === 'string' ? [] : photo),
    ...Object.values(rest).flatMap(photosIn),
  ];
}

it('is in every answer with a photo, for whoever may see that photo', async () => {
  const { owner, sellerId, itemId, front, showId } = await createScene();
  const buyer = await api.addPerson({}, { displayName: 'The Buyer' });
  const { handle } = owner;
  const first = await api.addOffer(itemId, { buyerId: buyer.id });
  const countered = await api.call(owner, 'POST', `/v1/offers/${first}/counter`, {
    amountCents: 4_500,
  });
  expect([countered.statusCode, countered.body]).toEqual([201, expect.any(String)]);
  const offerId = countered.json<{ id: string }>().id;
  await api.call(buyer, 'POST', '/v1/follows', { itemId });
  const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
  await api.call(buyer, 'POST', '/v1/wants', { cardId: item?.cardId, copy: 'any' });
  const sold = await api.addItem(sellerId, { ...SLAB, visibility: 'live', priceCents: 5_000 });
  await addPhoto(sold, { checks: { ...CHECKS, cut: CUT } });
  const customer = await api.addPerson({}, { displayName: 'The Customer' });
  const { saleId } = await api.addOnlineSale(sold, { state: 'delivered', buyerId: customer.id });
  const shown = await api.call(owner, 'POST', '/v1/me/collection', {
    card: {
      sport: 'golf',
      brand: 'Upper Deck',
      year: '2001',
      setName: 'Golf',
      cardNumber: '1',
      player: 'T',
    },
  });
  await addPhoto(shown.json<{ id: string }>().id, { checks: { ...CHECKS, cut: CUT } });
  expect((await api.call(owner, 'POST', '/v1/me/collection/show')).statusCode).toBeLessThan(300);
  const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });

  const answers: [who: Person | undefined, path: string][] = [
    [undefined, `/listings?seller=${handle}`],
    [undefined, `/listings/${itemId}`],
    [undefined, `/collections/${handle}`],
    [owner, `/items?sellerId=${sellerId}`],
    [owner, `/items/${itemId}`],
    [owner, `/deals?tab=pending`],
    [buyer, `/deals?tab=pending`],
    [buyer, `/offers/${offerId}`],
    [owner, `/sales?as=seller`],
    [customer, `/sales?as=buyer`],
    [owner, `/sales/${saleId}`],
    [customer, `/sales/${saleId}`],
    [buyer, '/me/waiting'],
    [buyer, '/follows?what=items'],
    [buyer, '/wants/matches'],
    [buyer, `/shows/${showId}/mine`],
    [admin, `/admin/items/${itemId}`],
  ];
  for (const [who, path] of answers) {
    const photos = photosIn(await ask(who, path));
    const studio = photos.filter(({ link }) => !link.includes('/other'));
    expect({ path, found: studio.length > 0 }).toEqual({ path, found: true });
    // The one more photo is a whole one.
    const { others = [], cards = [] } = Object.groupBy(photos, ({ cut }) =>
      cut === null ? 'others' : 'cards',
    );
    for (const { cut } of cards) expect({ path, cut }).toEqual({ path, cut: CUT });
    const isPage = /^\/(?:listings|items|admin\/items)\/|^\/items\?/.test(path);
    expect({ path, whole: others.length }).toEqual({ path, whole: isPage ? 1 : 0 });
    expect({ path, cards: cards.length > 0 }).toEqual({ path, cards: true });
  }
  expect(front).toEqual(expect.any(String));
});

it('says nothing that a stranger does not see on the picture anyway', async () => {
  const { itemId, owner } = await createScene();
  const answers = JSON.stringify([
    await ask(undefined, `/listings/${itemId}`),
    await ask(undefined, `/listings?seller=${owner.handle}`),
  ]);
  for (const word of [
    'checks',
    'cornerState',
    'foundCorners',
    'measured',
    '1234.5',
    'original',
    'warnings',
  ])
    expect(answers).not.toContain(word);
});

it('is null for a whole photo, and for one from before that nobody has looked at', async () => {
  for (const checks of [
    null,
    { ...CHECKS }, // since before D82
    { ...CHECKS, cut: null },
    { ...CHECKS, cornerState: 'unsure' as const, cut: null },
  ]) {
    const { itemId, owner } = await createScene(checks);
    for (const [who, path] of [
      [undefined, `/listings/${itemId}`],
      [undefined, `/listings?seller=${owner.handle}`],
      [owner, `/items/${itemId}`],
    ] as const) {
      const cuts = photosIn(await ask(who, path)).map(({ cut }) => cut);
      expect(cuts.length).toBeGreaterThan(0);
      expect(cuts.every((cut) => cut === null)).toBe(true);
    }
  }
});

it('goes with the photo: a private one is only for its shop', async () => {
  const { itemId, owner } = await createScene();
  await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, itemId));
  const stranger = await api.addPerson();
  for (const who of [undefined, stranger]) {
    expect((await api.call(who, 'GET', `/v1/listings/${itemId}`)).statusCode).toBe(404);
    expect(JSON.stringify(await ask(who, `/listings?seller=${owner.handle}`))).not.toContain(
      '0.83056',
    );
  }
  expect((await api.call(stranger, 'GET', `/v1/items/${itemId}`)).statusCode).toBe(403);
  expect(photosIn(await ask(owner, `/items/${itemId}`))).toHaveLength(3);
});

it('is that of the picture which shows, while another one is made', async () => {
  const { itemId, owner, front } = await createScene();
  const change = await api.call(owner, 'PATCH', `/v1/items/${itemId}/photos/${front}`, {
    corners: null,
  });
  expect(change.statusCode).toBeLessThan(300);
  const [row] = await api.db.select().from(itemPhotos).where(eq(itemPhotos.id, front));
  expect(row).toMatchObject({ status: 'processing', checks: { cut: CUT } });
  const page = photosIn(await ask(undefined, `/listings/${itemId}`));
  expect(page[0]?.cut).toEqual(CUT);
});
