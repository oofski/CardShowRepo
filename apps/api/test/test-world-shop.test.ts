import { randomUUID } from 'node:crypto';

import { businessConfig, type DatabaseConfig } from '@app/config';
import { auditLog, cards, createPool, items, shows, testPairs, users } from '@app/db';
import { createEmptyTestDatabase, createTestDatabase } from '@app/db/testing';
import type { Cut } from '@app/domain';
import { createSupabaseAuth, createSupabaseStorage } from '@app/providers';
import { and, eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from 'vitest';

import { EXAMPLES } from '../src/test-world/examples.ts';
import { NEIGHBORS } from '../src/test-world/neighbors.ts';
import { openTestWorld } from '../src/test-world/world.ts';
import { buildBareApp } from './bare-app.ts';
import { outcomeOf } from './permission-table.ts';
import { APP_ORIGIN, asTestWorld, type Person } from './test-api.ts';
import { everythingIn, type Pair, startTwoWorlds, type TwoWorlds } from './two-worlds.ts';

// POST /v1/admin/testing: what a tester finds, and that it goes on where it was after any break (D73).

let two: TwoWorlds;
beforeAll(async () => {
  two = await startTwoWorlds(inject('databaseServerUrl'));
});
afterAll(() => two.close());

const addAdmin = (values = {}) =>
  two.real.addPerson({ hasSecondFactor: true }, { isAdmin: true, displayName: 'Sam', ...values });
/** Each neighbor has files of its own too (D80). They come once, for the whole team. */
const PICTURES_OF_NEIGHBORS = NEIGHBORS.flatMap(({ stock }) =>
  stock.filter(({ picture }) => picture !== undefined),
).length;
const start = (admin: Person) => two.real.call(admin, 'POST', '/v1/admin/testing');
async function ask<T>(who: { id: string }, path: string, admin = two.admin): Promise<T> {
  const response = await two.askAs(admin, who.id, 'GET', `/v1${path}`);
  if (response.statusCode !== 200) throw new Error(`${path}: ${response.body}`);
  return response.json<T>();
}
interface Card {
  id: string;
  title: string;
  visibility: string;
  priceCents: number | null;
  costCents: number | null;
  slab: { grader: string; grade: string; certNumber: string | null } | null;
  photos: { links: { large: string; thumbnail: string } }[];
}

it('says whether it is switched on', async () => {
  const { real, admin } = two;
  expect((await real.call(admin, 'GET', '/v1/admin/testing')).json()).toEqual({ isOn: true });
  const without = await import('./test-api.ts').then(({ startTestApi }) =>
    startTestApi(inject('databaseServerUrl')),
  );
  const other = await without.addPerson({}, { isAdmin: true });
  expect((await without.call(other, 'GET', '/v1/admin/testing')).json()).toEqual({ isOn: false });
  const refused = await without.call(other, 'POST', '/v1/admin/testing');
  expect([refused.statusCode, refused.json()]).toMatchObject([
    409,
    { error: { code: 'testing_off' } },
  ]);
  expect((await without.call(other, 'GET', `/v1/testing/${randomUUID()}/me`)).statusCode).toBe(404);
  expect(await without.db.select().from(testPairs)).toEqual([]);
  await without.close();
});

it('makes a buyer and a shop with the name of the admin, both confirmed and with the same terms', async () => {
  const { pair } = two;
  expect(pair).toEqual({
    buyer: {
      id: expect.any(String) as string,
      handle: expect.stringMatching(/^test_buyer_[0-9a-f]{6}$/) as string,
      displayName: "Pat's Test Buyer",
      email: expect.stringMatching(/^buyer-[0-9a-f]{6}@example\.com$/) as string,
    },
    seller: {
      id: expect.any(String) as string,
      handle: expect.stringMatching(/^test_shop_[0-9a-f]{6}$/) as string,
      displayName: "Pat's Test Shop",
      email: expect.stringMatching(/^seller-[0-9a-f]{6}@example\.com$/) as string,
    },
  });
  const both = {
    verificationLevel: 1,
    isAdmin: false,
    termsAgreed: '2026-12-01',
  };
  const phone = expect.stringMatching(/^\+120255501\d\d$/) as string;
  expect(await ask(pair.buyer, '/me')).toMatchObject({
    ...pair.buyer,
    ...both,
    phone,
    sellers: [],
  });
  expect(await ask(pair.seller, '/me')).toMatchObject({
    ...pair.seller,
    ...both,
    phone,
    sellers: [{ role: 'owner', plan: 'team', payoutsEnabled: false }],
  });
});

it('has nine examples with a picture, in all the states that there are', async () => {
  const { pair, real } = two;
  const { items: listed } = await ask<{ items: Card[] }>(pair.seller, '/items');
  expect(listed.map(({ visibility, priceCents }) => [visibility, priceCents === null])).toEqual([
    ['live', true], // Ask me
    ['live', false],
    ['live', false],
    ['teaser', false],
    ['live', false],
    ['live', false],
    ['next_show', false],
    ['private', false],
    ['live', false],
  ]);
  const own = await Promise.all(listed.map(({ id }) => ask<Card>(pair.seller, `/items/${id}`)));
  expect(own.filter(({ costCents }) => costCents !== null)).toHaveLength(3);
  expect(own.flatMap(({ slab }) => (slab === null ? [] : [slab.certNumber]))).toEqual([
    null,
    null,
    null,
    null,
    null,
  ]);
  for (const { photos } of own) {
    const { large, thumbnail } = photos[0]?.links ?? { large: '', thumbnail: '' };
    const [big, small] = await Promise.all(
      [large, thumbnail].map(async (link) =>
        sharp(Buffer.from(await (await fetch(link)).arrayBuffer())).metadata(),
      ),
    );
    expect([big?.format, small?.format]).toEqual(['webp', 'webp']);
    expect(big?.width).toBeGreaterThanOrEqual(600);
    expect(small?.width).toBeLessThanOrEqual(600);
  }
  const all = [...real.storage.files].filter(([key]) => key.startsWith('testing/photos/'));
  expect(all.length).toBe((EXAMPLES.length + PICTURES_OF_NEIGHBORS) * 2);
  const links = own.flatMap(({ photos }) => photos.map((photo) => photo.links.large));
  const sizes = all.filter(([key]) =>
    links.some((link) => link.includes(`/${key.split('/')[2]}/`)),
  );
  expect(sizes.length).toBe(EXAMPLES.length * 2);
  expect(sizes.reduce((sum, [, { body }]) => sum + body.length, 0)).toBeLessThan(700_000);
});

it('shows a buyer what is for sale, at the booth of a show that is on now', async () => {
  const { pair } = two;
  const { listings } = await ask<{ listings: { id: string; seller: { handle: string } }[] }>(
    pair.buyer,
    '/listings',
  );
  // Without the private one. The one for the next show is there, because the shop is at one.
  expect(listings.filter(({ seller }) => seller.handle === pair.seller.handle)).toHaveLength(8);
  const [show] = (
    await ask<{ shows: { id: string; name: string; isOn: boolean; days: { date: string }[] }[] }>(
      pair.buyer,
      '/shows',
    )
  ).shows;
  expect(show).toMatchObject({ name: 'Test Card Show', isOn: true });
  expect(show?.days).toHaveLength(14);
  const { booths } = await ask<{ booths: object[] }>(pair.buyer, `/shows/${show?.id}/booths`);
  expect(booths).toContainEqual(
    expect.objectContaining({ isConfirmed: true, tableNumber: expect.any(String) as string }),
  );
  const { booths: own } = await ask<{ booths: object[] }>(pair.seller, '/seller/booths');
  expect(own).toMatchObject([{ status: 'confirmed', show: { id: show?.id } }]);
});

it('starts again without a change: no second pair, no second shop, one line of history', async () => {
  const { real, world, admin, pair } = two;
  const before = await everythingIn(real);
  const count = await world.db.$count(items);
  const uploads = vi.spyOn(real.photoStorage, 'upload');
  const again = await start(admin);
  expect([again.statusCode, again.json()]).toEqual([200, pair]);
  expect(uploads).not.toHaveBeenCalled();
  uploads.mockRestore();
  expect(await everythingIn(real)).toEqual(before);
  expect(await world.db.$count(items)).toBe(count);
  const lines = await real.db.select().from(auditLog).where(eq(auditLog.actorId, admin.id));
  expect(lines).toMatchObject([
    { action: 'testing.started', entity: 'test_pair', entityId: admin.id },
  ]);
  expect(JSON.stringify(lines)).not.toContain('example.com');
});

it('gives the show its days again each time, and tells nobody', async () => {
  const { world, admin, pair } = two;
  const [show] = await world.db.select().from(shows);
  const long = new Date(Date.now() - 100 * 24 * 60 * 60_000);
  const past = { startsAt: long, endsAt: new Date(long.getTime() + 1_000) };
  await world.db.update(shows).set(past);
  expect(await ask(pair.buyer, '/shows')).toMatchObject({ shows: [] });
  const news = await world.database.query('select count(*)::int as n from app.notifications');
  expect((await start(admin)).statusCode).toBe(200);
  const now = await world.db.select().from(shows);
  expect(now).toHaveLength(1);
  expect(now[0]?.id).toBe(show?.id);
  expect(now[0]?.startsAt.getTime()).toBeLessThan(Date.now() - (24 * 60 * 60_000) / 2);
  expect(now[0]?.endsAt.getTime()).toBeGreaterThan(Date.now() + 11 * 24 * 60 * 60_000);
  expect(await ask(pair.seller, '/seller/booths')).toMatchObject({
    booths: [{ status: 'confirmed' }],
  });
  expect(await world.database.query('select count(*)::int as n from app.notifications')).toEqual(
    news,
  );
});

it('gives a shop its booth back that has changed it or left, because nobody else would', async () => {
  const { world, admin, pair } = two;
  interface Booth {
    id: string;
    status: string;
    tableNumber: string | null;
    show: { id: string };
  }
  const own = async () =>
    (await ask<{ booths: Booth[] }>(pair.seller, '/seller/booths')).booths[0] ?? 'none';
  const before = await own();
  if (before === 'none') throw new Error('No booth');
  const news = () =>
    world.database.query('select id, kind, count from app.notifications order by id');
  const known = await news(); // of the example offers
  const change = async (
    method: 'PATCH' | 'DELETE',
    id: string,
    body?: { tableNumber: null | string },
  ) => {
    const { statusCode } = await two.askAs(admin, pair.seller.id, method, `/v1/booths/${id}`, body);
    expect(statusCode).toBeLessThan(300);
  };
  const asEveryoneSeesIt = async () =>
    (
      await ask<{ booths: { seller: { handle: string } }[] }>(
        pair.buyer,
        `/shows/${before.show.id}/booths`,
      )
    ).booths.find(({ seller }) => seller.handle === pair.seller.handle);

  // The show has said yes to another one.
  await change('PATCH', before.id, { tableNumber: '214' });
  expect(await own()).toMatchObject({ status: 'claimed', tableNumber: '214' });
  expect((await start(admin)).statusCode).toBe(200);
  expect(await own()).toEqual({ ...before, tableNumber: '214' });
  expect(await asEveryoneSeesIt()).toMatchObject({ isConfirmed: true, tableNumber: '214' });

  for (const leave of [
    () => change('PATCH', before.id, { tableNumber: null }),
    () => change('DELETE', before.id),
  ]) {
    await leave();
    expect((await start(admin)).statusCode).toBe(200);
    expect(await own()).toEqual({ ...before, id: expect.any(String) as string });
  }
  expect(await asEveryoneSeesIt()).toMatchObject({ isConfirmed: true });
  expect(await news()).toEqual(known);
  expect(known.filter(({ kind }) => kind === 'booth_changed')).toEqual([]);
});

describe('a start that breaks', () => {
  it('goes on with the same pair, wherever it was', async () => {
    const { real, world } = two;
    const admin = await addAdmin();
    // The storage goes away in the middle of the pictures.
    const upload = real.photoStorage.upload.bind(real.photoStorage);
    let left = 5;
    const breaking = vi.spyOn(real.photoStorage, 'upload').mockImplementation((...file) => {
      if (left === 0) return Promise.reject(new Error('gone'));
      left -= 1;
      return upload(...file);
    });
    expect((await start(admin)).statusCode).toBe(500);
    breaking.mockRestore();
    const [row] = await real.db.select().from(testPairs).where(eq(testPairs.adminUserId, admin.id));
    expect(await world.db.$count(users, eq(users.id, row?.buyerId ?? ''))).toBe(0);
    expect((await two.askAs(admin, row?.buyerId ?? '', 'GET', '/v1/cards')).statusCode).toBe(403);

    // And then the database, in the middle of the shop.
    await world.database.query('alter table app.booths rename to away');
    const files = real.storage.files.size;
    expect((await start(admin)).statusCode).toBeGreaterThanOrEqual(500);
    await world.database.query('alter table app.away rename to booths');
    expect(await world.db.$count(users, eq(users.id, row?.sellerId ?? ''))).toBe(0);

    const pair = (await start(admin)).json<Pair>();
    expect([pair.buyer.id, pair.seller.id]).toEqual([row?.buyerId, row?.sellerId]);
    expect(real.storage.files.size).toBeLessThanOrEqual(files + EXAMPLES.length * 2);
    const theirs = [...real.storage.files.keys()].filter((key) =>
      key.startsWith('testing/photos/'),
    );
    expect(new Set(theirs.map((key) => key.split('/')[2])).size).toBe(
      EXAMPLES.length * 2 + PICTURES_OF_NEIGHBORS, // of two shops, and those at the other booths
    );
    expect((await ask<{ items: Card[] }>(pair.seller, '/items', admin)).items).toHaveLength(9);
    const isTheirs = and(eq(auditLog.actorId, admin.id), eq(auditLog.action, 'testing.started'));
    expect(await real.db.$count(auditLog, isTheirs)).toBe(1);
  });

  it('makes one pair and one shop when two phones begin at the same moment', async () => {
    const { real, world } = two;
    const admin = await addAdmin();
    const answers = await Promise.all([1, 2].map(() => start(admin)));
    expect(answers.map((one) => one.statusCode)).toEqual([200, 200]);
    expect(new Set(answers.map((one) => one.body)).size).toBe(1);
    const [row] = await real.db.select().from(testPairs).where(eq(testPairs.adminUserId, admin.id));
    expect(answers[0]?.json()).toMatchObject({
      buyer: { id: row?.buyerId },
      seller: { id: row?.sellerId },
    });
    const made = await world.database.query(
      `select count(*)::int as n from app.items i join app.seller_accounts a on a.id = i.seller_id
       where a.owner_user_id = $1`,
      [row?.sellerId],
    );
    expect(made).toEqual([{ n: 9 }]);
  });
});

// R5 and R10, for the API.
describe('a test world that nobody can use', () => {
  /** Another API on the same real database, whose test world is somewhere else. */
  async function startWith(database: DatabaseConfig) {
    const { real } = two;
    const pool = createPool(real.database.config, {
      applicationName: 'test',
      onConnectionError: () => {},
    });
    const storage = createSupabaseStorage({
      url: real.storage.url,
      secretKey: 'sb_secret_test',
      maxBytes: businessConfig.photos.uploadBytes,
    });
    const logger = { warn: () => {}, error: () => {} };
    const reportError = () => {};
    const options = { database, storage, appUrl: APP_ORIGIN, logger, reportError };
    const testWorld = openTestWorld(options);
    const { app } = await buildBareApp({
      pool,
      storage,
      testWorld,
      auth: createSupabaseAuth({ url: real.auth.url, publishableKey: 'test' }),
      serveDocs: false,
    });
    onTestFinished(async () => {
      await app.close();
      await testWorld.stop();
      await pool.end();
    });
    return async (method: 'GET' | 'POST', url: string) => {
      const authorization = `Bearer ${await real.auth.tokenFor(two.admin)}`;
      const answer = await app.inject({ method, url, headers: { authorization } });
      return answer.statusCode === 200 ? 200 : outcomeOf(answer);
    };
  }

  it.each<[string, () => Promise<DatabaseConfig>]>([
    [
      // What a pooler does that does not look at the name.
      'is the real one',
      async () => ({ ...two.real.database.config, mustBe: 'testing', poolMax: 2 }),
    ],
    [
      'gives no rights',
      async () => {
        const database = await createTestDatabase(inject('databaseServerUrl'));
        onTestFinished(() => database.drop());
        await database.query('revoke usage on schema app from app_service');
        return asTestWorld(database);
      },
    ],
    [
      'has no tables',
      async () => {
        const database = await createEmptyTestDatabase(inject('databaseServerUrl'));
        onTestFinished(() => database.drop());
        return asTestWorld(database);
      },
    ],
  ])('says that it is not possible now, and writes nowhere, when it %s', async (_name, find) => {
    const { real, pair } = two;
    const files = real.storage.files.size;
    const ask = await startWith(await find());
    const before = await everythingIn(real);
    expect(await ask('POST', '/v1/admin/testing')).toBe('503 unavailable');
    for (const path of ['me', 'listings', 'items', 'sitemap']) {
      const url = `/v1/testing/${pair.seller.id}/${path}`;
      expect([path, await ask('GET', url)]).toEqual([path, '503 unavailable']);
    }
    expect(await ask('GET', '/v1/admin/testing')).toBe(200);
    expect(await ask('GET', '/v1/listings')).toBe(200);
    expect(await everythingIn(real)).toEqual(before);
    expect(real.storage.files.size).toBe(files);
  });
});

it('says where the card is on each picture, and gives a world from before the pictures of now', async () => {
  const { real, world } = two;
  const { filler } = real.testWorld?.opened ?? {};
  if (filler === undefined) throw new Error('No test world');
  const admin = await addAdmin();
  const { seller } = (await start(admin)).json<Pair>();
  await filler.isDone();
  const shop = `select p.id from app.item_photos p join app.items i on i.id = p.item_id
    join app.seller_accounts a on a.id = i.seller_id where a.owner_user_id = '${seller.id}'`;
  const own = () => ask<{ items: Shown[] }>(seller, '/items', admin);
  const shapes = async () =>
    (await own()).items.map(({ photos }) => String(photos[0]?.cut?.shape)).toSorted();
  const [cards, slabs] = [Array(3).fill('card') as string[], Array(5).fill('slab') as string[]];
  expect(await shapes()).toEqual([...cards, ...slabs, 'undefined']); // the box has none
  // The place is right on the file itself: a pixel outside of each side is ground, and one inside is not.
  for (const { photos } of (await own()).items) {
    const [{ links, cut } = { links: { large: '', thumbnail: '' }, cut: null }] = photos;
    if (cut === null) continue;
    for (const link of [links.large, links.thumbnail]) {
      const file = Buffer.from(await (await fetch(link)).arrayBuffer());
      const { data, info } = await sharp(file)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      const { width, height } = info;
      const at = (x: number, y: number) => {
        const start = (Math.floor(y * height) * width + Math.floor(x * width)) * 3;
        return [...data.subarray(start, start + 3)];
      };
      // Light and grey, as far as the compression leaves it so beside strong colours.
      const isGround = (colour: number[]) =>
        Math.min(...colour) > 165 && Math.max(...colour) - Math.min(...colour) < 30;
      const [u, v] = [2.5 / width, 2.5 / height];
      const down = Array.from({ length: 21 }, (_, i) => cut.top + cut.height * (0.2 + i * 0.03));
      expect(down.every((y) => isGround(at(cut.left - u, y)))).toBe(true);
      expect(down.every((y) => isGround(at(cut.left + cut.width + u, y)))).toBe(true);
      expect(isGround(at(0.5, cut.top - v)) && isGround(at(0.5, cut.top + cut.height + v))).toBe(
        true,
      );
      const edges = down.map((y) => [at(cut.left - u, y), at(cut.left + u, y)] as const);
      const apart = edges.map(([out, inside]) =>
        Math.max(...out.map((c, i) => Math.abs(c - (inside[i] ?? 0)))),
      );
      expect(Math.max(...apart)).toBeGreaterThan(12);
    }
  }

  // As it was until D82: other files under the first name, and nobody had said anything about them.
  await world.database.query(
    `update app.item_photos set rendering = 1, checks = null where id in (${shop})`,
  );
  const files = [...real.storage.files.keys()];
  const ids = (await world.database.query(shop)).map(({ id }) => String(id));
  for (const key of files.filter((name) => ids.some((id) => name.includes(id)))) {
    const file = real.storage.files.get(key);
    if (file) real.storage.files.set(key.replace(/\/\d+-/, '/1-'), file);
    real.storage.files.delete(key);
  }
  // One of them the tester has taken away, and it does not come back.
  await world.database.query(`delete from app.item_photos where id = '${ids[0]}'`);
  expect(new Set(await shapes())).toEqual(new Set(['undefined']));
  await start(admin);
  await filler.isDone();
  expect(await shapes()).toHaveLength(9);
  expect((await own()).items.flatMap(({ photos }) => photos)).toHaveLength(8);
  const left = [...real.storage.files.keys()].filter((name) => ids.some((id) => name.includes(id)));
  const [old, renewed] = [/\/1-/, /\/(?!1-)\d+-/];
  expect(left.filter((name) => renewed.test(name))).toHaveLength(16);
  expect(left.filter((name) => old.test(name) && !name.includes(ids[0] ?? ''))).toEqual([]);
  // Nothing more to do.
  const upload = vi.spyOn(real.photoStorage, 'upload');
  await start(admin);
  await filler.isDone();
  expect(upload).not.toHaveBeenCalled();
  upload.mockRestore();
});
interface Shown {
  photos: { links: { large: string; thumbnail: string }; cut: Cut | null }[];
}

it('puts a colleague at the same show, with a shop of their own', async () => {
  const { world, pair } = two;
  const colleague = await addAdmin({ displayName: 'Kim Colleague' });
  const theirs = (await start(colleague)).json<Pair>();
  expect(theirs.seller.displayName).toBe("Kim's Test Shop");
  expect(await world.db.$count(shows)).toBe(1);
  const { listings } = await ask<{ listings: { seller: { displayName: string } }[] }>(
    pair.buyer,
    '/listings?q=mantle',
  );
  const shops = listings.map(({ seller }) => seller.displayName);
  expect(shops).toEqual(expect.arrayContaining(["Pat's Test Shop", "Kim's Test Shop"]));
});

it('starts for a colleague too after somebody has given one of the cards another player', async () => {
  const { world } = two;
  const isMantle = eq(cards.player, 'Mickey Mantle');
  await world.db.update(cards).set({ player: 'Somebody Else' }).where(isMantle);
  const admin = await addAdmin();
  const answer = await start(admin);
  expect(answer.statusCode).toBe(200);
  const { items: own } = await ask<{ items: Card[] }>(answer.json<Pair>().seller, '/items', admin);
  expect(own).toHaveLength(9);
  await world.db
    .update(cards)
    .set({ player: 'Mickey Mantle' })
    .where(eq(cards.player, 'Somebody Else'));
});

it('cuts a name that is too long to be shown', async () => {
  const admin = await addAdmin({ displayName: 'W'.repeat(50) });
  const { seller } = (await start(admin)).json<Pair>();
  expect(seller.displayName.length).toBeLessThanOrEqual(50);
});
