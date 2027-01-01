import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { loadConfig } from '@app/config';
import { photoKeys } from '@app/domain';
import { createSupabaseStorage } from '@app/providers';

import { CUTS } from '../../apps/api/src/test-world/pictures.ts';
import type { Input } from '../../apps/web/src/api/call.ts';
import type { Listing, Waiting } from '../../apps/web/src/api/schema.ts';
import type { Page } from '@playwright/test';

import { letters, type People, type Person, type World } from './person.ts';

// A buyer in the middle of a show, for the tests of Home: something of every kind waits, and four cards are watched.

type Card = NonNullable<Input<'POST /v1/items'>['body']['card']>;
/** The cards of the test world (D73), whose pictures are in the repository. */
const CARDS = {
  young: {
    sport: 'football',
    brand: 'Donruss',
    year: '2023',
    setName: 'Optic Preview',
    cardNumber: '311',
    parallel: 'Pink',
    player: 'Bryce Young',
  },
  harden: {
    sport: 'basketball',
    brand: 'Topps',
    year: '2025',
    setName: 'Holiday',
    cardNumber: 'SSV-AE',
    variation: 'Holiday Variation SSP',
    player: 'James Harden',
  },
  james: {
    sport: 'basketball',
    brand: 'Topps',
    year: '2025',
    setName: 'Living',
    cardNumber: '1',
    variation: 'Background Variation',
    player: 'LeBron James',
  },
  hachimura: {
    sport: 'basketball',
    brand: 'Topps',
    year: '2025',
    setName: 'Cosmic Chrome',
    cardNumber: '77',
    parallel: 'Nucleus',
    player: 'Rui Hachimura',
  },
  mantle: {
    sport: 'baseball',
    brand: 'Topps',
    year: '1952',
    setName: 'Topps',
    cardNumber: '311',
    player: 'Mickey Mantle',
  },
  morrell: {
    sport: 'baseball',
    brand: 'Allen & Ginter',
    year: '1888',
    setName: 'World’s Champions',
    player: 'John Morrell',
  },
  arkenberg: {
    sport: 'hockey',
    brand: 'Cold Front',
    year: '2026',
    setName: 'Cold Front',
    cardNumber: '35',
    player: 'Nils Arkenberg',
  },
  wembanyama: {
    sport: 'basketball',
    brand: 'Panini',
    year: '2023',
    setName: 'Prizm',
    cardNumber: '136',
    parallel: 'Silver',
    player: 'Victor Wembanyama',
  },
} as const satisfies Record<string, Card>;
export type Known = keyof typeof CARDS;

const PICTURES = new URL('../../apps/api/src/test-world/pictures/', import.meta.url);

/**
 * `isOwn`: with card numbers that no other test has, so that somebody can count the copies. Without it the names are those of
 * the real cards, for a picture.
 */
export function createScene(world: World, { isOwn = true } = {}) {
  const suffix = isOwn ? `-${letters(5).toUpperCase()}` : '';
  const cardOf = (name: Known) => {
    const card: Card = CARDS[name];
    return { ...card, ...(card.cardNumber && { cardNumber: card.cardNumber + suffix }) };
  };
  const { storage } = loadConfig({
    APP_ENV: 'local',
    DATABASE_URL: world.databaseUrl,
    STORAGE_URL: world.storageUrl,
  });
  const files = createSupabaseStorage({ ...storage, maxBytes: 1e7 });

  /** The picture of the test world, ready at once. */
  async function addPicture(itemId: string, name: Known): Promise<void> {
    const id = randomUUID();
    const keys = photoKeys(id, 1);
    for (const size of ['large', 'thumbnail'] as const) {
      const picture = await readFile(new URL(`${name}-${size}.webp`, PICTURES));
      await files.upload(keys[size], new Uint8Array(picture), 'image/webp');
    }
    const checks = {
      cornerState: 'found',
      foundCorners: null,
      warnings: [],
      measured: null,
      numbers: [],
      cut: CUTS[name] ?? null,
    };
    await world.query(
      `insert into app.item_photos (id, item_id, kind, status, rendering, checks)
         values ($1, $2, 'front', 'ready', 1, $3)`,
      [id, itemId, checks],
    );
  }
  const slabOf = (grade: string | null) =>
    grade === null ? {} : { slab: { grader: 'PSA' as const, grade } };

  /** For sale at the booth of this seller. `priceCents`: null = Ask me. `grade`: null = raw. */
  async function sell(
    seller: Person,
    name: Known,
    priceCents: number | null,
    grade: string | null = '10',
    { ships = false, hasPhoto = name !== 'wembanyama' } = {},
  ): Promise<string> {
    const { id } = await seller.ask('POST /v1/items', {
      body: {
        sellerId: seller.sellerId,
        card: cardOf(name),
        ...slabOf(grade),
        priceCents,
        ships,
      },
    });
    if (hasPhoto) await addPicture(id, name);
    await seller.ask('POST /v1/items/bulk', {
      body: { sellerId: seller.sellerId, itemIds: [id], visibility: 'live' },
    });
    return id;
  }
  async function change(seller: Person, itemId: string, priceCents: number): Promise<void> {
    const { version } = await seller.ask('GET /v1/items/{itemId}', { path: { itemId } });
    await seller.ask('PATCH /v1/items/{itemId}', {
      path: { itemId },
      body: { version, priceCents },
    });
  }
  const watch = (person: Person, itemId: string) =>
    person.ask('POST /v1/follows', { body: { itemId } });
  const offer = (person: Person, itemId: string, dollars: number, inCollection = false) =>
    person.ask('POST /v1/items/{itemId}/offers', {
      path: { itemId },
      body: { channel: 'booth', amountCents: dollars * 100, ...(inCollection && { inCollection }) },
    });
  const accept = (person: Person, offerId: string) =>
    person.ask('POST /v1/offers/{offerId}/accept', { path: { offerId } });
  const endsIn = (offerId: string, minutes: number) =>
    world.query(
      `update app.offers set expires_at = now() + make_interval(mins => $2) where id = $1`,
      [offerId, minutes],
    );
  const holdEndsIn = (offerId: string, minutes: number) =>
    world.query(
      `update app.reservations set expires_at = now() + make_interval(mins => $2) where offer_id = $1`,
      [offerId, minutes],
    );
  /** In a collection that others see. */
  async function keep(person: Person, name: Known, grade: string | null = '10'): Promise<string> {
    const { id } = await person.ask('POST /v1/me/collection', {
      body: { card: cardOf(name), ...slabOf(grade) },
    });
    if (name !== 'wembanyama') await addPicture(id, name);
    await person.ask('POST /v1/me/collection/show');
    return id;
  }
  return { addPicture, sell, change, watch, offer, accept, endsIn, holdEndsIn, keep };
}
export type Scene = ReturnType<typeof createScene>;

/** A show that is open at any time of the day, with four shops. */
export async function addHall(people: People) {
  const showId = await people.addShow({ name: 'Lakeport Card Show', city: 'Lakeport' });
  const at = (displayName: string, table: string) =>
    people.addSeller({ displayName, table, showId });
  return {
    showId,
    northside: await at('Northside Cards', '22'),
    seventh: await at('Seventh Inning', '7'),
    second: await at('Second Row Cards', '14'),
    ramsey: await at('Ramsey Row', '31'),
  };
}
export type Hall = Awaited<ReturnType<typeof addHall>>;

/** The day of the drawing: a seller has countered, a card is on hold, messages have come, and two things of a collection. */
export async function addBusyDay(
  people: People,
  scene: Scene,
  hall: Hall,
  { buyer, ships = false }: { buyer: Person; ships?: boolean },
) {
  const { northside, seventh, second, ramsey } = hall;
  const { sell, change, watch, offer, accept, endsIn, holdEndsIn, keep } = scene;
  const how = { ships };
  const young = await sell(northside, 'young', 9_000, '10', how);
  const james = await sell(second, 'james', 4_000, '9', how);
  const harden = await sell(ramsey, 'harden', 27_500, '10', how);
  const hachimura = await sell(seventh, 'hachimura', 2_400, '8', how);
  // Other copies of these, for "3 for sale from $42".
  await sell(ramsey, 'james', 4_200, '9', how);
  await sell(northside, 'james', 4_800, '9', how);
  await sell(second, 'harden', 24_000, '10', how);
  await sell(seventh, 'young', 11_000, '10', how);
  await sell(ramsey, 'hachimura', 2_600, '8', how);
  const mantle = await sell(second, 'mantle', 3_650_000, '2', how);
  for (const id of [hachimura, young, harden, james]) await watch(buyer, id);
  await change(second, james, 4_400);
  await change(ramsey, harden, 25_000);
  await change(northside, young, 8_500);
  // New for everybody.
  await sell(ramsey, 'morrell', null, null, how);
  await sell(second, 'james', 1_400, null, how);
  await sell(northside, 'arkenberg', 1_200, null, how);
  await sell(second, 'wembanyama', 72_500, '10', how);

  const first = await offer(buyer, young, 75);
  const counter = await northside.ask('POST /v1/offers/{offerId}/counter', {
    path: { offerId: first.id },
    body: { amountCents: 8_000 },
  });
  await endsIn(counter.id, 6);
  const agreed = await offer(buyer, hachimura, 22);
  await accept(seventh, agreed.id);
  await holdEndsIn(agreed.id, 18);

  const { thread } = await buyer.ask('POST /v1/threads', {
    body: { itemId: james, body: 'Do you still have it?', clientId: randomUUID() },
  });
  for (const body of ['Yes.', 'Still here. Ask for Dana.']) {
    await second.ask('POST /v1/threads/{threadId}/messages', {
      path: { threadId: thread.id },
      body: { body, clientId: randomUUID() },
    });
  }

  const sam = await people.addPerson({ displayName: 'Sam Field' });
  const maya = await people.addPerson({ displayName: 'Maya Patel' });
  const shown = await keep(buyer, 'arkenberg', null);
  const sold = await keep(buyer, 'young', null);
  const asked = await offer(sam, shown, 180, true);
  await endsIn(asked.id, 1_400);
  const done = await offer(maya, sold, 12, true);
  await accept(buyer, done.id);
  await holdEndsIn(done.id, 5 * 24 * 60);

  const own = await offer(buyer, harden, 225);
  await endsIn(own.id, 24);
  const large = await offer(buyer, mantle, 34_000);
  await endsIn(large.id, 28);
  return {
    items: { young, james, harden, hachimura, mantle },
    offers: { counter: counter.id, held: agreed.id, asked: asked.id, done: done.id, own: own.id },
    threadId: thread.id,
    people: { sam, maya },
  };
}

/**
 * A page on a phone that is at this show, as if somebody had opened the show on it before. Other tests can have a show that is
 * on at the same time, and then nobody would know at which one this phone is.
 */
export async function openAt(person: Person, showId: string, path: string): Promise<Page> {
  const page = await person.open('/health');
  await page.evaluate((id) => localStorage.setItem('phone:show', JSON.stringify(id)), showId);
  if (path !== '/health') await page.goto(path);
  return page;
}

/** Somebody opens the page of a show that is on, and the app has noticed it. The web server has drawn the page before that. */
export async function goToShow(page: Page, showId: string): Promise<void> {
  await page.goto(`/shows/${showId}`);
  await page.waitForFunction((id) => localStorage.getItem('phone:show')?.includes(id), showId);
}

/** All of it at once, and the phone of the buyer is at the show. */
export async function busyDay(people: People, world: World) {
  const scene = createScene(world);
  const hall = await addHall(people);
  const buyer = await people.addPerson({ displayName: 'Riley Chen' });
  const made = await addBusyDay(people, scene, hall, { buyer });
  const open = (path: string) => openAt(buyer, hall.showId, path);
  return { scene, hall, buyer, open, ...made };
}

/** What people want, as the API gives it once we have told people that we count. Tests put it in the place of the answer. */
export const wantedFrom = (listings: readonly Listing[], counts: readonly number[]) => ({
  cards: listings.slice(0, counts.length).map((listing, index) => ({
    wantedBy: counts[index] ?? 10,
    listing,
    lowestCents: listing.price.cents ?? 0,
    highestBidCents: null,
  })),
});

export type { Waiting };
