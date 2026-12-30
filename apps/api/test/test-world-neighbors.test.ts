import { businessConfig } from '@app/config';
import {
  blocks,
  cards,
  countPeople,
  follows,
  items,
  messages,
  offers,
  reservations,
  sellerAccounts,
  users,
  wantItems,
} from '@app/db';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  onTestFinished,
} from 'vitest';

import { EXAMPLES } from '../src/test-world/examples.ts';
import type { Filler } from '../src/test-world/filler.ts';
import { CROWD, NEIGHBORS } from '../src/test-world/neighbors.ts';
import { openTestWorld } from '../src/test-world/world.ts';
import { buildBareApp } from './bare-app.ts';
import { outcomeOf } from './permission-table.ts';
import { APP_ORIGIN, asTestWorld, DAY, type Person } from './test-api.ts';
import {
  everythingIn,
  inTestWorld,
  type Pair,
  startTwoWorlds,
  type TwoWorlds,
} from './two-worlds.ts';
import { createSupabaseAuth } from '@app/providers';

// What a tester finds around their two people (D80): neighbors with the same cards, offers, a card on hold, hearts whose price
// has moved, a want list, messages and a crowd. It comes in the way of the app itself, once, and nothing twice.

const { wanted, watchers } = businessConfig;
const SINCE = wanted.since;
const dayBefore = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
/** Whether what somebody adds today is counted. */
function countFrom(since: string | null): void {
  Object.assign(wanted, { since });
  Object.assign(watchers, { since });
}

let two: TwoWorlds;
beforeAll(async () => {
  countFrom(dayBefore(10));
  two = await startTwoWorlds(inject('databaseServerUrl'));
});
beforeEach(() => countFrom(dayBefore(10)));
afterAll(async () => {
  countFrom(SINCE);
  await two.close();
});

const addAdmin = (from = two) =>
  from.real.addPerson({ hasSecondFactor: true }, { isAdmin: true, displayName: 'Sam' });
/** With everything that comes after the answer. */
async function start(admin: Person, from = two): Promise<Pair> {
  const answer = await from.real.call(admin, 'POST', '/v1/admin/testing');
  expect([answer.statusCode, answer.body]).toMatchObject([200, expect.any(String)]);
  await isDone(from);
  return answer.json<Pair>();
}
async function isDone({ real: { testWorld } }: TwoWorlds): Promise<void> {
  await testWorld?.opened.filler.isDone();
  expect(testWorld?.problems).toEqual([]);
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
async function as<T>(
  who: { id: string },
  method: Method,
  path: string,
  { body, admin = two.admin }: { body?: Record<string, unknown>; admin?: Person } = {},
): Promise<T> {
  const response = await two.askAs(admin, who.id, method, `/v1${path}`, body);
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return (response.body === '' ? undefined : response.json()) as T;
}

interface Tile {
  id: string;
  title: string;
  card: { id: string; player: string; parallel: string } | null;
  slab: { grader: string; grade: string } | null;
  price: { cents: number | null };
  photo: { large: string; thumbnail: string } | null;
  seller: { handle: string; displayName: string };
  watchers?: number;
}
interface Offer {
  id: string;
  status: string;
  isYourTurn: boolean;
  amountCents: number;
  itemId: string;
  itemTitle: string;
  hold: { id: string; isActive: boolean } | null;
  booth: { tableNumber: string } | null;
  other: { handle: string; displayName: string };
}
interface Thread {
  id: string;
  unread: number;
  lastMessage: { body: string; from: string };
  other: { displayName: string };
}
interface Waiting {
  count: number;
  offers: Offer[];
  threads: Thread[];
  theirs: { count: number; offers: Offer[] };
  inShop: number;
}
interface Follow {
  id: string;
  firstPriceCents: number | null;
  listing: Tile | null;
}
interface Want {
  id: string;
  title: string;
  offered: { count: number; lowestPriceCents: number | null };
}
const waiting = (pair: Pair, admin?: Person) =>
  as<Waiting>(pair.buyer, 'GET', '/me/waiting', admin && { admin });
const hearts = async (pair: Pair, admin?: Person) =>
  (await as<{ follows: Follow[] }>(pair.buyer, 'GET', '/follows?what=items', admin && { admin }))
    .follows;
const wants = async (pair: Pair, admin?: Person) =>
  (await as<{ wants: Want[] }>(pair.buyer, 'GET', '/wants', admin && { admin })).wants;
const listingsOf = async (handle: string) =>
  (await as<{ listings: Tile[] }>(two.pair.buyer, 'GET', `/listings?seller=${handle}&limit=100`))
    .listings;
/** The offers of the crowd that wait for the shop. */
const offersFor = async (pair: Pair, admin?: Person) =>
  (
    await as<{ deals: Offer[] }>(
      pair.seller,
      'GET',
      '/deals?tab=pending&as=seller',
      admin && { admin },
    )
  ).deals.filter(({ isYourTurn }) => isYourTurn);

/** How many rows each table has, without the days of the show and the history. */
async function countsIn({ world }: TwoWorlds): Promise<Record<string, number>> {
  const { rows } = await world.asOwner.execute<{ name: string }>(sql`
    select table_name as name from information_schema.tables
    where table_schema = 'app' and table_type = 'BASE TABLE' order by 1`);
  const counts: Record<string, number> = {};
  for (const { name } of rows) {
    const found = await world.asOwner.execute<{ n: number }>(
      sql.raw(`select count(*)::int as n from app.${name}`),
    );
    counts[name] = found.rows[0]?.n ?? 0;
  }
  return counts;
}
/** As if so many minutes had gone by since the offers and holds of this world began. */
async function passTime({ world }: TwoWorlds, minutes: number): Promise<void> {
  const time = sql`make_interval(mins => ${minutes})`;
  const { createdAt, expiresAt } = offers;
  await world.db
    .update(offers)
    .set({ createdAt: sql`${createdAt} - ${time}`, expiresAt: sql`${expiresAt} - ${time}` });
  await world.db
    .update(reservations)
    .set({ expiresAt: sql`${reservations.expiresAt} - ${time}` })
    .where(sql`${reservations.releasedAt} is null`);
}

const dollars = (cents = 0) => `$${(cents / 100).toLocaleString('en-US')}`;
/** The show is always on, and a message stays for days. */
const TIME_OF_DAY = /\b(?:today|tonight|tomorrow|until|noon|o.clock|morning|evening|afternoon)\b/i;
const firstName = (displayName: string) => displayName.split(' ')[0];

const HANDLES = NEIGHBORS.map(({ handle }) => handle);
const isNeighbor = ({ seller }: Tile) => HANDLES.includes(seller.handle);

describe('the neighbors', () => {
  it('stand at the show in booths of their own, with a picture of nearly every card', async () => {
    const { pair, world } = two;
    const [show] = (await as<{ shows: { id: string }[] }>(pair.buyer, 'GET', '/shows')).shows;
    interface Booth {
      tableNumber: string;
      isConfirmed: boolean;
      itemCount: number;
      seller: { handle: string };
    }
    const { booths } = await as<{ booths: Booth[] }>(
      pair.buyer,
      'GET',
      `/shows/${show?.id}/booths`,
    );
    const theirs = booths.filter(({ seller }) => HANDLES.includes(seller.handle));
    expect(theirs.map(({ tableNumber }) => tableNumber)).toEqual(['7', '14', '22', '31', '38']);
    for (const booth of theirs) expect(booth).toMatchObject({ isConfirmed: true });
    for (const [index, { handle, stock }] of NEIGHBORS.entries()) {
      const all = await listingsOf(handle);
      expect(all).toHaveLength(stock.length);
      expect(theirs[index]).toMatchObject({ itemCount: stock.length, seller: { handle } });
      const links = all.flatMap(({ photo }) => (photo ? [photo.large, photo.thumbnail] : []));
      for (const link of links) {
        expect(link).toContain('/testing/photos/');
        expect((await fetch(link)).status).toBe(200);
      }
      // Only these have none, because their photo would say 10.
      const without = all.filter(({ photo }) => photo === null);
      expect(without.map(({ slab }) => slab?.grade)).toEqual(without.map(() => '9'));
      expect(without.length).toBeLessThanOrEqual(1);
    }
    const people = await world.db.select().from(users).where(like(users.handle, 'test\\_%'));
    for (const { email, phone } of people) {
      expect(email).toMatch(/@example\.com$/);
      expect(phone).toMatch(/^\+120255501\d\d$/);
    }
  });

  it('have a picture only of what the card is: in this holder with this grade, or in none', () => {
    const shown = NEIGHBORS.flatMap(({ stock }) => stock).filter(({ picture }) => picture);
    expect(shown.length).toBeGreaterThan(20);
    for (const { key, picture, slab } of shown) {
      const example = EXAMPLES.find((one) => one.picture === picture);
      expect([key, slab ?? 'raw']).toEqual([key, example?.slab ?? 'raw']);
    }
  });

  it('have the cards of the example shop in the same grade at other prices, in other grades, and two more', async () => {
    const own = await listingsOf(two.pair.seller.handle);
    const theirs = (await Promise.all(HANDLES.map(listingsOf))).flat();
    const gradeOf = ({ slab }: Tile) => slab && `${slab.grader} ${slab.grade}`;
    const copiesOf = (tile: Tile) => theirs.filter(({ card }) => card?.id === tile.card?.id);
    const same = own.filter((tile) =>
      copiesOf(tile).some(
        (copy) => gradeOf(copy) === gradeOf(tile) && copy.price.cents !== tile.price.cents,
      ),
    );
    expect(same.length).toBeGreaterThanOrEqual(7);
    const others = own.filter((tile) =>
      copiesOf(tile).some((one) => gradeOf(one) !== gradeOf(tile)),
    );
    expect(others.length).toBeGreaterThanOrEqual(3);
    const { items: stock } = await as<{ items: { card: Tile['card'] }[] }>(
      two.pair.seller,
      'GET',
      '/items',
    );
    // Not by the id: a card that the shop has not published is in no catalog yet.
    const nameOf = ({ card }: Pick<Tile, 'card'>) => card && `${card.player} ${card.parallel}`;
    const known = new Set(stock.map(nameOf));
    const more = theirs.filter((tile) => tile.card !== null && !known.has(nameOf(tile)));
    expect(new Set(more.map(({ card }) => card?.parallel))).toEqual(new Set(['Foil', 'Gold']));
    expect(more).toHaveLength(2);
    for (const { price } of theirs) expect(price.cents).toBeGreaterThan(0);
  });

  it('are nobody whom an admin can be, and neither is the crowd', async () => {
    const { admin, askAs, real } = two;
    const before = await everythingIn(real);
    for (const { id } of [...NEIGHBORS, ...CROWD]) {
      for (const [method, path] of [
        ['GET', '/v1/me'],
        ['GET', '/v1/items'],
        ['GET', '/v1/deals?tab=pending'],
        ['POST', '/v1/me/sign-out'],
      ] as const) {
        expect(outcomeOf(await askAs(admin, id, method, path))).toBe('403 testing_over');
      }
    }
    expect(await everythingIn(real)).toEqual(before);
  });
});

describe('the test buyer', () => {
  it('watches five cards, of which one costs less and one costs more than when they began', async () => {
    const found = await hearts(two.pair);
    expect(found).toHaveLength(5);
    expect(found.every(({ listing }) => listing !== null && isNeighbor(listing))).toBe(true);
    const moves = found.map(({ firstPriceCents, listing }) =>
      Math.sign((listing?.price.cents ?? 0) - (firstPriceCents ?? 0)),
    );
    expect(moves.toSorted((a, b) => a - b)).toEqual([-1, 0, 0, 0, 1]);
    // The largest change comes first, as in the app.
    const { follows: moved } = await as<{ follows: Follow[] }>(
      two.pair.buyer,
      'GET',
      '/follows?what=items&sort=moved',
    );
    expect(moved.slice(0, 2).map(({ listing }) => listing?.card?.player)).toEqual([
      'LeBron James',
      'James Harden',
    ]);
  });

  it('looks for three cards that somebody at the show has', async () => {
    const found = await wants(two.pair);
    expect(found).toHaveLength(3);
    for (const { offered } of found) expect(offered.count).toBeGreaterThan(0);
    const [show] = (await as<{ shows: { id: string }[] }>(two.pair.buyer, 'GET', '/shows')).shows;
    const walk = await as<{ cards: { wantIds: string[] }[]; holds: Offer[] }>(
      two.pair.buyer,
      'GET',
      `/shows/${show?.id}/mine`,
    );
    const wanted = new Set(walk.cards.flatMap(({ wantIds }) => wantIds));
    expect([...wanted].toSorted()).toEqual(found.map(({ id }) => id).toSorted());
    expect(walk.holds).toHaveLength(1);
    // None at the own test shop. So it is news for the buyer when the same person makes one cheaper there.
    const { matches } = await as<{ matches: { listing: Tile }[] }>(
      two.pair.buyer,
      'GET',
      '/wants/matches',
    );
    expect(matches.length).toBeGreaterThanOrEqual(3);
    expect(matches.every(({ listing }) => isNeighbor(listing))).toBe(true);
  });

  it('has a counteroffer to answer, a card on hold, an own offer that waits and one unread message', async () => {
    const found = await waiting(two.pair);
    expect(found.count).toBe(3);
    const [counter] = found.offers.filter(({ status }) => status === 'open');
    const [held] = found.offers.filter(({ status }) => status === 'accepted');
    expect(found.offers).toHaveLength(2);
    expect(counter).toMatchObject({ isYourTurn: true, booth: { tableNumber: '14' } });
    expect(held).toMatchObject({ hold: { isActive: true }, booth: { tableNumber: '7' } });
    expect(found.theirs).toMatchObject({ count: 1, offers: [{ isYourTurn: false }] });
    expect(found.threads).toMatchObject([{ unread: 1, lastMessage: { from: 'seller' } }]);
    // The counteroffer answers one of their own, as in the real app.
    const { turns } = await as<{ turns: Offer[] }>(two.pair.buyer, 'GET', `/offers/${counter?.id}`);
    expect(turns.map(({ status }) => status)).toEqual(['countered', 'open']);
    // And they can say yes to it.
    expect(turns[1]?.amountCents).toBeGreaterThan(turns[0]?.amountCents ?? 0);
    // The message names the same price. It would say yes to the first one otherwise.
    const said = found.threads[0]?.lastMessage.body ?? '';
    expect(said.match(/\$[\d,.]*\d/g)).toEqual([dollars(turns[1]?.amountCents)]);
    expect(said).not.toMatch(TIME_OF_DAY);
  });
});

describe('the test seller', () => {
  it('has two offers of two people, one unread message, and others with the same cards', async () => {
    const { pair } = two;
    const found = await offersFor(pair);
    expect(found).toHaveLength(2);
    expect(new Set(found.map(({ other }) => other.handle)).size).toBe(2);
    expect(found.every(({ other }) => CROWD.some(({ handle }) => handle === other.handle))).toBe(
      true,
    );
    expect(await as<Waiting>(pair.seller, 'GET', '/me/waiting')).toMatchObject({
      count: 0,
      inShop: 3, // with the message
    });
    const { threads } = await as<{ threads: Thread[] }>(
      pair.seller,
      'GET',
      '/threads?side=selling',
    );
    const asks = threads.filter(({ lastMessage }) => lastMessage.from === 'buyer');
    expect(asks).toHaveLength(1);
    expect(asks[0]?.lastMessage.body).not.toMatch(TIME_OF_DAY);
    // Three people, and nobody takes two of them for one.
    const met = [...found, ...asks].map(({ other }) => firstName(other.displayName));
    expect(new Set(met).size).toBe(3);
    expect(new Set(CROWD.map(({ displayName }) => firstName(displayName))).size).toBe(CROWD.length);
    // The page of the card for which one of them is has something to say.
    for (const { itemId } of found) {
      const { card } = await as<Tile>(pair.seller, 'GET', `/listings/${itemId}`);
      const { listings } = await as<{ listings: Tile[] }>(
        pair.seller,
        'GET',
        `/listings?cardId=${card?.id}`,
      );
      expect(listings.filter(isNeighbor).length).toBeGreaterThan(1);
    }
  });
});

/** The job of the full hour. */
const count = () => two.world.db.transaction((tx) => countPeople(tx));
interface Wanted {
  wantedBy: number;
  listing: Tile;
}
const wantedCards = async (query = '') =>
  (await as<{ cards: Wanted[] }>(two.pair.buyer, 'GET', `/cards/wanted${query}`)).cards;

describe('what people want', () => {
  /** People watch an item from the day after. */
  const makeOlder = () =>
    two.world.db.update(follows).set({ createdAt: sql`${follows.createdAt} - interval '1 day'` });

  it('comes from the job that counts, with enough people for each step', async () => {
    const { world, pair } = two;
    // Nobody has written a number by hand. The job runs soon, and once more at each full hour.
    expect(await world.database.query('select from app.wanted_cards')).toEqual([]);
    expect(await world.database.query('select from app.item_watchers')).toEqual([]);
    const jobs = await world.database.query(
      `select count(*)::int as n from pgboss.job where name = 'people.count'`,
    );
    expect(jobs).toEqual([{ n: 1 }]);

    await makeOlder();
    await count();
    const found = await wantedCards();
    expect(found.length).toBeGreaterThanOrEqual(5);
    expect(found.length).toBeLessThanOrEqual(7);
    const [ten = 0, next = 0, third = 0] = wanted.steps;
    expect(found.map(({ wantedBy }) => wantedBy).slice(0, 3)).toEqual([third, next, ten]);
    expect(found[0]?.listing.card?.player).toBe('James Harden');
    // The page of a card asks only for the list of its sport, and fewer than five are none.
    const ofOneSport = await wantedCards('?sport=baseball');
    expect(ofOneSport).toHaveLength(5);
    expect(ofOneSport[0]).toMatchObject({
      wantedBy: next,
      listing: { card: { player: 'Mickey Mantle' } },
    });

    const seen = (await Promise.all(HANDLES.map(listingsOf))).flat();
    const watched = seen.flatMap(({ watchers: people }) => people ?? []);
    expect(watched.toSorted((a, b) => b - a)).toEqual([12, 7 + 1]); // with the test buyer
    const own = (await listingsOf(pair.seller.handle)).flatMap(
      ({ watchers: people }) => people ?? [],
    );
    expect(own).toEqual([5]);
  });

  it('waits for the day from which on it counts, and comes with the next start after that', async () => {
    countFrom(dayBefore(0));
    const own = await startTwoWorlds(inject('databaseServerUrl'));
    onTestFinished(() => own.close());
    const crowd = CROWD.map(({ id }) => id);
    const added = async () => [
      await own.world.db.$count(wantItems, inArray(wantItems.userId, crowd)),
      await own.world.db.$count(follows, inArray(follows.userId, crowd)),
    ];
    expect(await added()).toEqual([0, 0]);
    countFrom(null);
    await start(own.admin, own);
    expect(await added()).toEqual([0, 0]);
    countFrom(dayBefore(1));
    await start(own.admin, own);
    const [ten = 0, next = 0, third = 0] = wanted.steps;
    expect(await added()).toEqual([third + next + 5 * ten, 12 + 7 + 5]);
    await own.world.db.transaction((tx) => countPeople(tx));
    const { rows } = await own.world.db.execute(sql`select people from app.wanted_cards`);
    expect(rows).toHaveLength(7);
  });
});

describe('what people want, when the app begins to count anew', () => {
  it('comes again, because what was there before is not counted, and only once', async () => {
    const own = await startTwoWorlds(inject('databaseServerUrl'));
    onTestFinished(() => own.close());
    const { db } = own.world;
    const crowd = CROWD.map(({ id }) => id);
    const added = async () => [
      await db.$count(wantItems, inArray(wantItems.userId, crowd)),
      await db.$count(follows, inArray(follows.userId, crowd)),
    ];
    /** What the job writes: a day later, because people watch from the day after. */
    const counted = async () => {
      await db.update(follows).set({ createdAt: sql`${follows.createdAt} - interval '1 day'` });
      await db.transaction((tx) => countPeople(tx));
      const { rows } = await db.execute(sql`select (select count(*)::int from app.wanted_cards)
        as wanted, (select count(*)::int from app.item_watchers) as watched`);
      return rows[0];
    };
    const before = await added();
    // The app has said something new two days ago, and the crowd is there for five days. No worker runs in here, so the job
    // of the first start still waits, as that of each full hour does for a moment. There is only one at a time.
    await db.update(wantItems).set({ createdAt: sql`${wantItems.createdAt} - interval '5 days'` });
    await db.update(follows).set({ createdAt: sql`${follows.createdAt} - interval '5 days'` });
    countFrom(dayBefore(2));
    expect(await counted()).toEqual({ wanted: 0, watched: 0 });
    await start(own.admin, own);
    expect(await added()).toEqual(before);
    expect(await counted()).toEqual({ wanted: 7, watched: 3 });
    const all = await countsIn(own);
    await start(own.admin, own);
    expect(await countsIn(own)).toEqual(all);
  });
});

describe('another start', () => {
  it('makes nothing twice', async () => {
    const [before, first] = [await countsIn(two), await waiting(two.pair)];
    const real = await everythingIn(two.real);
    for (let n = 0; n < 3; n += 1) await start(two.admin);
    expect(await countsIn(two)).toEqual(before);
    expect((await waiting(two.pair)).offers.map(({ id }) => id)).toEqual(
      first.offers.map(({ id }) => id),
    );
    expect(await everythingIn(two.real)).toEqual(real);
  });

  it('makes fresh offers and a fresh hold once the time of the last ones is over, for other cards', async () => {
    const { pair, admin } = two;
    const before = { counts: await countsIn(two), waiting: await waiting(pair) };
    const old = [
      ...before.waiting.offers,
      ...before.waiting.theirs.offers,
      ...(await offersFor(pair)),
    ];
    await passTime(two, 31);
    expect(await waiting(pair)).toMatchObject({ offers: [], theirs: { count: 0 } });
    expect(await offersFor(pair)).toEqual([]);

    await start(admin);
    const now = await waiting(pair);
    const fresh = [...now.offers, ...now.theirs.offers, ...(await offersFor(pair))];
    expect(fresh.map(({ status }) => status).toSorted()).toEqual(
      ['accepted', 'open', 'open', 'open', 'open'], // on hold, countered, own, and two for the shop
    );
    const items = (some: Offer[]) => some.map(({ itemId }) => itemId);
    expect(items(fresh).filter((id) => items(old).includes(id))).toEqual([]);
    const counts = await countsIn(two);
    for (const table of ['users', 'items', 'item_photos', 'follows', 'want_items', 'messages']) {
      expect([table, counts[table]]).toEqual([table, before.counts[table]]);
    }
  });

  it('goes on when all cards of a kind have had their turn', async () => {
    const { pair, admin } = two;
    for (let n = 0; n < 7; n += 1) {
      await passTime(two, 31);
      await start(admin);
      const { offers: found, theirs } = await waiting(pair);
      expect([found.length, theirs.count, (await offersFor(pair)).length]).toEqual([2, 1, 2]);
      await count();
      expect(await wantedCards('?sport=baseball')).toHaveLength(5); // also with some on hold
    }
  });

  it('leaves everything as the tester has left it', async () => {
    const admin = await addAdmin();
    const pair = await start(admin);
    const by = { admin };
    // The buyer: a heart less, a card less on the list, the message read, and yes to the counteroffer.
    const [heart, ...otherHearts] = await hearts(pair, admin);
    await as(pair.buyer, 'DELETE', `/follows/${heart?.id}`, by);
    const [want, ...otherWants] = await wants(pair, admin);
    await as(pair.buyer, 'DELETE', `/wants/${want?.id}`, by);
    const found = await waiting(pair, admin);
    const [counter] = found.offers.filter(({ status }) => status === 'open');
    const [held] = found.offers.filter(({ status }) => status === 'accepted');
    await as(pair.buyer, 'POST', `/reservations/${held?.hold?.id}/cancel`, by);
    await as(pair.buyer, 'POST', `/offers/${counter?.id}/accept`, by);
    await as(pair.buyer, 'POST', '/notifications/read', { ...by, body: { all: true } });
    // The seller: one offer declined, one card sold, one with another price and one gone.
    const [declined, sold] = await offersFor(pair, admin);
    await as(pair.seller, 'POST', `/offers/${declined?.id}/decline`, by);
    await as(pair.seller, 'POST', `/items/${sold?.itemId}/mark-sold`, {
      ...by,
      body: { clientId: crypto.randomUUID(), priceCents: 40_000, showId: null },
    });
    interface Own {
      id: string;
      version: number;
      visibility: string;
      priceCents: number | null;
      card: { player: string } | null;
    }
    const stock = async () => (await as<{ items: Own[] }>(pair.seller, 'GET', '/items', by)).items;
    const of = (all: Own[], player: string) => all.find(({ card }) => card?.player === player);
    const before = await stock();
    const young = of(before, 'Bryce Young');
    await as(pair.seller, 'PATCH', `/items/${young?.id}`, {
      ...by,
      body: { version: young?.version, priceCents: 7_700 },
    });
    await as(pair.seller, 'DELETE', `/items/${of(before, 'Tamarack')?.id}`, by);

    await start(admin);
    await passTime(two, 31);
    await start(admin);
    expect(await hearts(pair, admin)).toEqual(otherHearts);
    expect((await wants(pair, admin)).map(({ id }) => id)).toEqual(otherWants.map(({ id }) => id));
    const after = await stock();
    expect(after).toHaveLength(before.length - 1);
    expect(of(after, 'Bryce Young')).toMatchObject({ priceCents: 7_700 });
    expect(after.some(({ id }) => id === sold?.itemId)).toBe(
      before.some(({ id }) => id === sold?.itemId),
    );
    const { rows } = await two.world.db.execute(sql`
      select status from app.offers where id in (${declined?.id}, ${counter?.id}) order by status`);
    expect(rows).toEqual([{ status: 'accepted' }, { status: 'declined' }]);
    const now = await waiting(pair, admin);
    // What they have said yes to is over, and the new ones are for other cards.
    const dealt = [counter?.itemId, held?.itemId];
    expect(now.offers.filter(({ itemId }) => dealt.includes(itemId))).toEqual([]);
    expect([now.offers.length, now.theirs.count]).toEqual([2, 1]);
    const news = await offersFor(pair, admin);
    expect(news).toHaveLength(2);
    expect(news.map(({ itemId }) => itemId)).not.toContain(declined?.itemId);
  });

  it('brings back no list that somebody has emptied, and no message that they have read', async () => {
    const admin = await addAdmin();
    const pair = await start(admin);
    const by = { admin };
    for (const { id } of await hearts(pair, admin)) {
      await as(pair.buyer, 'DELETE', `/follows/${id}`, by);
    }
    for (const { id } of await wants(pair, admin)) {
      await as(pair.buyer, 'DELETE', `/wants/${id}`, by);
    }
    const isOwn = inArray(
      messages.senderId,
      [...NEIGHBORS, ...CROWD].map(({ id }) => id),
    );
    const written = await two.world.db.$count(messages, isOwn);
    await passTime(two, 31);
    await start(admin);
    expect([await hearts(pair, admin), await wants(pair, admin)]).toEqual([[], []]);
    expect(await two.world.db.$count(messages, isOwn)).toBe(written);
  });

  it('makes no new offer while one still waits, and one as soon as none does', async () => {
    const admin = await addAdmin();
    const pair = await start(admin);
    const by = { admin };
    const [first, second] = await offersFor(pair, admin);
    await as(pair.seller, 'POST', `/offers/${first?.id}/decline`, by);
    await start(admin);
    expect((await offersFor(pair, admin)).map(({ id }) => id)).toEqual([second?.id]);
    await as(pair.seller, 'POST', `/offers/${second?.id}/decline`, by);
    await start(admin);
    expect(await offersFor(pair, admin)).toHaveLength(2);
  });

  it('ends no offer of somebody else for the hearts of a new tester', async () => {
    // The card that costs more by now had a price below this offer, and that would have ended it.
    const found = await hearts(two.pair);
    const dearer = found.find(
      ({ firstPriceCents, listing }) => (listing?.price.cents ?? 0) > (firstPriceCents ?? Infinity),
    );
    const price = dearer?.listing?.price.cents ?? 0;
    const amountCents = price - 100;
    expect(amountCents).toBeGreaterThan(dearer?.firstPriceCents ?? Infinity);
    const { id } = await as<Offer>(two.pair.buyer, 'POST', `/items/${dearer?.listing?.id}/offers`, {
      body: { channel: 'booth', amountCents },
    });
    const admin = await addAdmin();
    const pair = await start(admin);
    expect(await as<Offer>(two.pair.buyer, 'GET', `/offers/${id}`)).toMatchObject({
      status: 'open',
    });
    const theirs = await hearts(pair, admin);
    expect(theirs).toHaveLength(5);
    const same = theirs.find(({ listing }) => listing?.id === dearer?.listing?.id);
    expect(same).toMatchObject({ firstPriceCents: price, listing: { price: { cents: price } } });
    await as(two.pair.buyer, 'POST', `/offers/${id}/withdraw`);
  });

  it('has nothing for a shop that has nothing for sale any more, and does not fail', async () => {
    const admin = await addAdmin();
    const pair = await start(admin);
    const isShop = eq(sellerAccounts.ownerUserId, pair.seller.id);
    const shop = two.world.db.select({ id: sellerAccounts.id }).from(sellerAccounts).where(isShop);
    await passTime(two, 31);
    const { items: stock } = await as<{ items: { id: string }[] }>(pair.seller, 'GET', '/items', {
      admin,
    });
    await as(pair.seller, 'POST', '/items/bulk', {
      admin,
      body: { itemIds: stock.map(({ id }) => id), visibility: 'private' },
    });
    await start(admin);
    expect(await offersFor(pair, admin)).toEqual([]);
    expect(await two.world.db.$count(items, inArray(items.sellerId, shop))).toBe(stock.length);
  });

  it('works when the buyer has blocked a neighbor, and when a card has got another player', async () => {
    const own = await startTwoWorlds(inject('databaseServerUrl'));
    onTestFinished(() => own.close());
    const { admin, pair, world, askAs } = own;
    // As POST /blocks does it, which needs a conversation with each of them.
    await world.db
      .insert(blocks)
      .values(NEIGHBORS.slice(0, 4).map(({ id }) => ({ blockerId: pair.buyer.id, blockedId: id })));
    await world.db
      .update(cards)
      .set({ player: 'Somebody Else' })
      .where(eq(cards.player, 'Mickey Mantle'));
    await passTime(own, 31);
    await start(admin, own);
    const found = (await askAs(admin, pair.buyer.id, 'GET', '/v1/me/waiting')).json<Waiting>();
    // Only the last one still talks to them.
    expect(
      [...found.offers, ...found.theirs.offers].map(({ booth }) => booth?.tableNumber),
    ).toEqual(['38', '38', '38']);
  });
});

describe('a tester who goes on without a new start', () => {
  it('gets fresh offers with the next page once the last ones are over, and nobody waits for them', async () => {
    const own = await startTwoWorlds(inject('databaseServerUrl'));
    onTestFinished(() => own.close());
    const { admin, pair, askAs, world } = own;
    const open = () => world.db.$count(offers, sql`status = 'open' and expires_at > now()`);
    const look = () => askAs(admin, pair.seller.id, 'GET', '/v1/me');
    await passTime(own, 31);
    expect(await open()).toBe(0);
    await look();
    await isDone(own);
    expect(await open()).toBe(0); // the clock of this process says that it is too early to look
    const now = Date.now;
    onTestFinished(() => void (Date.now = now));
    Date.now = () => now() + 31 * 60_000;
    expect((await look()).statusCode).toBe(200);
    Date.now = now;
    await isDone(own);
    expect(await open()).toBe(4);
  });

  it('gets what is missing when they become the other person, whatever the clock says', async () => {
    const admin = await addAdmin();
    const pair = await start(admin);
    const by = { admin };
    const look = async (who: { id: string }) => {
      expect((await two.askAs(admin, who.id, 'GET', '/v1/me')).statusCode).toBe(200);
      await isDone(two);
    };
    // The seller answers both offers. As long as they stay the seller nothing new comes at once.
    const first = await offersFor(pair, admin);
    for (const { id } of first) await as(pair.seller, 'POST', `/offers/${id}/decline`, by);
    await look(pair.seller);
    expect(await offersFor(pair, admin)).toEqual([]);
    // "Be the buyer" and "Be the seller" in the bar tell the server nothing. It sees who asks.
    await look(pair.buyer);
    await look(pair.seller);
    const second = await offersFor(pair, admin);
    expect(second).toHaveLength(2);
    expect(second.filter(({ id }) => first.some((one) => one.id === id))).toEqual([]);

    await look(pair.buyer);
    const before = await waiting(pair, admin);
    expect([before.offers.length, before.theirs.count]).toEqual([2, 1]);
    const [counter] = before.offers.filter(({ status }) => status === 'open');
    await as(pair.buyer, 'POST', `/offers/${counter?.id}/decline`, by);
    await as(pair.buyer, 'POST', `/offers/${before.theirs.offers[0]?.id}/withdraw`, by);
    expect(await waiting(pair, admin)).toMatchObject({ count: 2, theirs: { count: 0 } });
    await look(pair.seller);
    await look(pair.buyer);
    const after = await waiting(pair, admin);
    expect([after.offers.length, after.theirs.count]).toEqual([2, 1]);
    // And nothing twice, however often they change.
    const counts = await countsIn(two);
    for (const who of [pair.seller, pair.buyer, pair.seller, pair.buyer]) await look(who);
    expect(await countsIn(two)).toEqual(counts);
  });

  it('never waits long for fresh ones, also after a start that has found nothing missing', async () => {
    const own = await startTwoWorlds(inject('databaseServerUrl'));
    onTestFinished(() => own.close());
    const { admin, pair, askAs, world } = own;
    const open = () => world.db.$count(offers, sql`status = 'open' and expires_at > now()`);
    const real = Date.now;
    onTestFinished(() => void (Date.now = real));
    let gone = 0;
    const pass = async (minutes: number) => {
      await passTime(own, minutes);
      gone += minutes;
      Date.now = () => real() + gone * 60_000;
    };
    const look = async () => {
      expect((await askAs(admin, pair.seller.id, 'GET', '/v1/me')).statusCode).toBe(200);
      await isDone(own);
    };
    await look();
    expect(await open()).toBe(4);
    await pass(29);
    await start(admin, own);
    const all = await world.db.$count(offers);
    await pass(2); // the offers have ended a minute ago, and the last start was two minutes ago
    expect(await open()).toBe(0);
    await look();
    expect(await open()).toBe(4);
    expect(await world.db.$count(offers)).toBeGreaterThan(all);
  });

  it('is nobody who has not started: for them nothing is made', async () => {
    const { world } = two;
    const buyer = await world.addPerson();
    const before = await countsIn(two);
    expect((await world.call(buyer, 'GET', '/v1/me')).statusCode).toBe(200);
    await isDone(two);
    expect(await countsIn(two)).toEqual(before);
  });
});

/** Another API on the same two databases, as during a deploy. */
async function startAnother({ real }: TwoWorlds, change: Partial<{ filler: Filler }> = {}) {
  const { testWorld } = real;
  if (testWorld === undefined) throw new Error('There is no test world');
  const problems: unknown[] = [];
  const opened = openTestWorld({
    database: asTestWorld(testWorld.database),
    storage: real.photoStorage,
    appUrl: APP_ORIGIN,
    logger: { warn: () => {}, error: () => {} },
    reportError: (error) => problems.push(error),
  });
  const { createPool } = await import('@app/db');
  const pool = createPool(real.database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  const { app } = await buildBareApp({
    pool,
    storage: real.photoStorage,
    auth: createSupabaseAuth({ url: real.auth.url, publishableKey: 'test' }),
    adminsNeedSecondFactor: true,
    testWorld: { ...opened, ...change },
    serveDocs: false,
  });
  onTestFinished(async () => {
    await app.close();
    await opened.stop();
    await pool.end();
  });
  const ask = async (admin: Person, method: Method, url: string, body?: object) => {
    const authorization = `Bearer ${await real.auth.tokenFor(admin)}`;
    return app.inject({
      method,
      url,
      headers: { authorization },
      ...(body && { payload: body }),
    });
  };
  return {
    opened,
    problems,
    start: (admin: Person) => ask(admin, 'POST', '/v1/admin/testing'),
    ask,
  };
}

const STOCK = NEIGHBORS.flatMap(({ stock }) => stock);
/** What is there of the neighbors and the crowd, whoever has made it. */
async function around({ world }: TwoWorlds) {
  const everybody = [...NEIGHBORS, ...CROWD].map(({ id }) => id);
  const [found] = await world.database.query(
    `select (select count(*)::int from app.users where id = any($1::uuid[])) as people,
      (select count(*)::int from app.items i join app.seller_accounts a on a.id = i.seller_id
        where a.owner_user_id = any($1::uuid[])) as items,
      (select count(*)::int from app.item_photos p join app.items i on i.id = p.item_id
        join app.seller_accounts a on a.id = i.seller_id where a.owner_user_id = any($1::uuid[])) as photos,
      (select count(*)::int from app.booths b join app.seller_accounts a on a.id = b.seller_id
        where a.owner_user_id = any($1::uuid[]) and b.status = 'confirmed') as booths,
      (select count(*)::int from app.want_items where user_id = any($1::uuid[])) as wants`,
    [everybody],
  );
  return found;
}
const [TEN = 0, NEXT = 0, THIRD = 0] = wanted.steps;
const ALL_AROUND = {
  people: NEIGHBORS.length + CROWD.length,
  items: STOCK.length,
  photos: STOCK.filter(({ picture }) => picture !== undefined).length,
  booths: NEIGHBORS.length,
  wants: THIRD + NEXT + 5 * TEN,
};
const silent: Filler = {
  fill: () => Promise.resolve(),
  keepFresh: () => {},
  isDone: () => Promise.resolve(),
  stop: () => Promise.resolve(),
};
/** Two worlds in which nobody has started testing yet. */
async function startEmpty() {
  const { startTestApi } = await import('./test-api.ts');
  const real = await startTestApi(inject('databaseServerUrl'), {
    adminsNeedSecondFactor: true,
    withTestWorld: true,
  });
  onTestFinished(() => real.close());
  const { testWorld } = real;
  if (testWorld === undefined) throw new Error('There is no test world');
  const empty = { real, world: { database: testWorld.database } } as unknown as TwoWorlds;
  return empty;
}

describe('a world from before', () => {
  it('gets all of it with the next start, and keeps what is there', async () => {
    const own = await startEmpty();
    // As version 1.0.35 has made it: the two people, the shop and the show.
    const old = await startAnother(own, { filler: silent });
    const admin = await addAdmin(own);
    const first = await old.start(admin);
    expect(first.statusCode).toBe(200);
    expect(await around(own)).toEqual({ people: 0, items: 0, photos: 0, booths: 0, wants: 0 });
    const stockOf = () =>
      own.world.database.query(
        `select i.id, i.price_cents, i.visibility, i.version from app.items i
         join app.seller_accounts a on a.id = i.seller_id where a.owner_user_id = $1 order by i.id`,
        [first.json<Pair>().seller.id],
      );
    const stock = await stockOf();
    expect(stock).toHaveLength(9);

    expect(await start(admin, own)).toEqual(first.json());
    expect(await around(own)).toEqual(ALL_AROUND);
    expect(await stockOf()).toEqual(stock);
  });

  it('keeps what the buyer looks for already, to the cent, and adds only the rest', async () => {
    const own = await startEmpty();
    const old = await startAnother(own, { filler: silent });
    const admin = await addAdmin(own);
    const { buyer } = (await old.start(admin)).json<Pair>();
    // Two of the examples, as a price alert from the page of a card saves them.
    const cardOf = (picture: string) => EXAMPLES.find((one) => one.picture === picture)?.card;
    const slab = { copy: 'slab', grader: 'PSA', grade: '10' };
    for (const want of [
      { card: cardOf('harden'), ...slab, maxPriceCents: 20_000 },
      { card: cardOf('young'), ...slab, maxPriceCents: null },
    ]) {
      const added = await old.ask(admin, 'POST', inTestWorld(buyer.id, '/v1/wants'), want);
      expect([added.statusCode, added.body]).toEqual([201, expect.any(String)]);
    }
    const listOf = () =>
      own.world.database.query(
        `select id, card ->> 'player' as player, max_price_cents, updated_at from app.want_items
         where user_id = $1 order by created_at, id`,
        [buyer.id],
      );
    const newsOf = (ids: unknown[]) =>
      own.world.database.query(
        `select want_id, item_id from app.want_matches where want_id = any($1::uuid[]) order by 1, 2`,
        [ids],
      );
    const before = await listOf();
    expect(before).toHaveLength(2);
    const both = before.map(({ id }) => id);
    const known = await newsOf(both);

    await start(admin, own);
    const after = await listOf();
    expect(after.slice(0, 2)).toEqual(before);
    expect(after.slice(2)).toMatchObject([{ player: 'Tamarack', max_price_cents: null }]);
    // What the neighbors have for these two is news, and the job tells it. Only the new entry begins with what is there.
    expect(await newsOf(both)).toEqual(known);
    expect((await newsOf([after[2]?.['id']])).length).toBeGreaterThan(0);
  });
});

describe('the very first start', () => {
  it('shows no card of a neighbor before its photo and its booth are there', async () => {
    const own = await startEmpty();
    const admin = await addAdmin(own);
    const { storage } = own.real.testWorld?.opened ?? {};
    if (storage === undefined) throw new Error('There is no test world');
    const withPicture = NEIGHBORS.map(({ stock }) => stock.filter(({ picture }) => picture).length);
    /** What everybody can see at this moment. */
    const look = () =>
      own.world.database.query(
        `select u.handle, count(l.item_id)::int as cards, count(p.id)::int as photos,
          bool_or(b.status = 'confirmed') as has_booth
         from app.users u join app.seller_accounts a on a.owner_user_id = u.id
         join app.listings l on l.seller_id = a.id
         left join app.item_photos p on p.item_id = l.item_id
         left join app.booths b on b.seller_id = a.id
         where u.id = any($1::uuid[]) group by u.handle order by u.handle`,
        [NEIGHBORS.map(({ id }) => id)],
      );
    const complete = NEIGHBORS.map(({ handle, stock }, index) => {
      return { handle, cards: stock.length, photos: withPicture[index], has_booth: true };
    });
    // Each upload is a moment in which somebody can open the page.
    const seen: Awaited<ReturnType<typeof look>> = [];
    const moments = new Set<number>();
    const upload = storage.upload.bind(storage);
    storage.upload = async (...file) => {
      const now = await look();
      moments.add(now.length);
      seen.push(...now);
      return upload(...file);
    };
    await start(admin, own);
    for (const shop of [...seen, ...(await look())]) expect(complete).toContainEqual(shop);
    expect(await look()).toHaveLength(NEIGHBORS.length);
    // They come one after the other, so a slow storage holds up only the next one.
    expect([...moments]).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('two who start at the same moment', () => {
  it('make nothing twice, also on two servers, and each gets offers of their own', async () => {
    const own = await startEmpty();
    const other = await startAnother(own);
    const admins = [await addAdmin(own), await addAdmin(own)];
    const answers = await Promise.all(
      admins.flatMap((admin) => [
        own.real.call(admin, 'POST', '/v1/admin/testing'),
        other.start(admin),
      ]),
    );
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200, 200]);
    await isDone(own);
    await other.opened.filler.isDone();
    expect(other.problems).toEqual([]);
    expect(await around(own)).toEqual(ALL_AROUND);
    const buyers = [0, 2].map((at) => answers[at]?.json<Pair>().buyer.id);
    const found = await own.world.database.query(
      `select count(*) filter (where status = 'open' and made_by = 'seller')::int as countered,
        count(*) filter (where status = 'open' and made_by = 'buyer')::int as own,
        count(*) filter (where status = 'accepted')::int as held,
        (select count(*)::int from app.follows f where f.user_id = o.buyer_id) as hearts,
        (select count(*)::int from app.want_items w where w.user_id = o.buyer_id) as wants
       from app.offers o where buyer_id = any($1::uuid[]) group by buyer_id`,
      [buyers],
    );
    const each = { countered: 1, own: 1, held: 1, hearts: 5, wants: 3 };
    expect(found).toEqual([each, each]);
    const [holds] = await own.world.database.query(
      `select count(distinct item_id)::int as n from app.reservations where released_at is null`,
    );
    expect(holds).toEqual({ n: 2 });
    const [forShops] = await own.world.database.query(
      `select count(*)::int as n from app.offers where status = 'open' and buyer_id = any($1::uuid[])`,
      [CROWD.map(({ id }) => id)],
    );
    expect(forShops).toEqual({ n: 4 });
  });

  it('do not wait for each other: the answer comes while a colleague still gets theirs', async () => {
    const own = await startEmpty();
    const [first, second] = [await addAdmin(own), await addAdmin(own)];
    const { filler, storage } = own.real.testWorld?.opened ?? {};
    if (filler === undefined || storage === undefined) throw new Error('There is no test world');
    // A storage that does not answer: the pictures of the neighbors never come to an end.
    const upload = storage.upload.bind(storage);
    let answer = () => {};
    const waits = new Promise<void>((resolve) => (answer = resolve));
    let uploads = 0;
    storage.upload = async (...file) => {
      uploads += 1;
      if (uploads > 18) await waits; // those of the first shop are there
      return upload(...file);
    };
    expect((await own.real.call(first, 'POST', '/v1/admin/testing')).statusCode).toBe(200);
    await expect.poll(() => uploads, { timeout: 60_000 }).toBeGreaterThan(18);
    uploads = -18; // and those of the second one come too
    const begun = await own.real.call(second, 'POST', '/v1/admin/testing');
    expect(begun.statusCode).toBe(200);
    // Not even for the short time that somebody waits for their own.
    const { buyer, seller } = begun.json<Pair>();
    const waited = filler.fill({ buyerId: buyer.id, sellerId: seller.id }).then(() => 'at once');
    const time = new Promise((resolve) => setTimeout(resolve, 300, 'later'));
    expect(await Promise.race([waited, time])).toBe('at once');
    answer();
    await isDone(own);
    expect(await around(own)).toEqual(ALL_AROUND);
  });
});

describe('a server that stops in between', () => {
  it('leaves the rest to the next start, wherever it was', async () => {
    const own = await startEmpty();
    const admin = await addAdmin(own);
    const stops = [0, 40, 80, 150, 250, 400, 600];
    for (const ms of stops) {
      const server = await startAnother(own);
      const asked = server.start(admin);
      await new Promise((resolve) => setTimeout(resolve, ms));
      await server.opened.filler.stop();
      expect((await asked).statusCode).toBe(200);
    }
    const pair = await start(admin, own);
    expect(await around(own)).toEqual(ALL_AROUND);
    const [found] = await own.world.database.query(
      `select count(*) filter (where status = 'open')::int as open,
        count(*) filter (where status = 'accepted')::int as held from app.offers where buyer_id = $1`,
      [pair.buyer.id],
    );
    expect(found).toEqual({ open: 2, held: 1 });
  });

  it('says what it could not make, makes the rest, and tries again with the next start', async () => {
    const own = await startEmpty();
    const admin = await addAdmin(own);
    const { testWorld } = own.real;
    if (testWorld === undefined) throw new Error('There is no test world');
    await own.world.database.query('alter table app.want_items rename to away');
    const answer = await own.real.call(admin, 'POST', '/v1/admin/testing');
    expect(answer.statusCode).toBe(200);
    await testWorld.opened.filler.isDone();
    expect(testWorld.problems.length).toBeGreaterThan(0);
    await own.world.database.query('alter table app.away rename to want_items');
    expect(await around(own)).toEqual({ ...ALL_AROUND, wants: 0 });
    testWorld.problems.length = 0;
    await start(admin, own);
    expect(await around(own)).toEqual(ALL_AROUND);
  });
});

it('needs no payments, and no card can be sent', async () => {
  const { rows } = await two.world.db.execute(sql`
    select count(*) filter (where channel = 'online')::int as online, count(*)::int as n from app.offers`);
  expect(rows[0]).toMatchObject({ online: 0 });
  const isTheirs = inArray(
    items.sellerId,
    two.world.db
      .select({ id: sellerAccounts.id })
      .from(sellerAccounts)
      .where(
        inArray(
          sellerAccounts.ownerUserId,
          NEIGHBORS.map(({ id }) => id),
        ),
      ),
  );
  expect(await two.world.db.$count(items, and(isTheirs, eq(items.ships, true)))).toBe(0);
});
