import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  auditLog,
  bids,
  cardJoins,
  cards,
  items,
  lockItem,
  offers,
  type Transaction,
  USER_LOCK,
  users,
  wantItems,
  withTransaction,
  createPool,
} from '@app/db';
import { findWrongListings } from '@app/db/testing';
import { type CardIdentity, cardIdentityKey } from '@app/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { isCard } from '../src/catalog.ts';
import { DAY, type Person, startTestApi, type TestApi } from './test-api.ts';
import { codeOf } from './test-deals.ts';

let api: TestApi;
let admin: Person;
let pool: Pool;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'), { connections: 20 });
  admin = await api.addPerson({}, { isAdmin: true });
  pool = createPool(api.database.config, { applicationName: 'bids', onConnectionError: () => {} });
});
afterAll(async () => {
  await pool.end();
  await api.close();
});

interface CardBody {
  id: string;
  player: string;
  source: string;
}
interface CardPage {
  card: CardBody;
  items: number;
  published: number;
  similar: CardBody[];
  joined: { id: string }[];
}
const get = async (cardId: string) =>
  (await api.call(admin, 'GET', `/v1/admin/cards/${cardId}`)).json<CardPage>();
const correct = (cardId: string, body: object) =>
  api.call(admin, 'PATCH', `/v1/admin/cards/${cardId}`, { ...body });
/** The other card that a refusal names. */
const namedIn = (response: Awaited<ReturnType<typeof correct>>) =>
  response
    .json<{ error: { details?: { path: string; issue: string }[] } }>()
    .error.details?.find(({ path }) => path === '/cardId')?.issue;
const join = (cardId: string, intoCardId: string) =>
  api.call(admin, 'POST', `/v1/admin/cards/${cardId}/join`, { intoCardId });
const publicCard = async (cardId: string) => {
  const response = await api.call(undefined, 'GET', `/v1/cards/${cardId}`);
  return response.statusCode === 200 ? response.json<CardBody>().id : codeOf(response);
};

let count = 0;
/** Of a set that no other test uses. */
const nextCard = (values: Partial<CardIdentity> = {}): CardIdentity => ({
  sport: 'golf',
  brand: 'Upper Deck',
  year: '2001',
  setName: `Set ${(count += 1)}`,
  insertName: '',
  cardNumber: '1',
  variation: '',
  parallel: '',
  player: 'Tiger Woods',
  ...values,
});
async function addSeller() {
  const owner = await api.addPerson();
  return { owner, sellerId: await api.addSeller(owner, { plan: 'team' }) };
}
type Seller = Awaited<ReturnType<typeof addSeller>>;
/** A seller types a card in, and perhaps publishes the item, which moves the card to the catalog for everyone. */
async function typeCard({ owner }: Seller, card: CardIdentity, isPublished = true) {
  const added = await api.call(owner, 'POST', '/v1/items', { card, ships: false });
  expect(codeOf(added)).toBe('201');
  const { id: itemId, card: saved } = added.json<{ id: string; card: CardBody }>();
  if (isPublished) await publish(owner, itemId);
  return { itemId, cardId: saved.id };
}
const publish = (owner: Person, ...itemIds: string[]) =>
  api.call(owner, 'POST', '/v1/items/bulk', { itemIds, visibility: 'live' });
const cardOf = async (itemId: string) =>
  (await api.db.select().from(items).where(eq(items.id, itemId)))[0]?.cardId;
const statusOf = async (table: typeof offers | typeof bids, id: string) =>
  (await api.db.select({ status: table.status }).from(table).where(eq(table.id, id)))[0]?.status;
const addWant = async (userId: string, card: CardIdentity, values: object = {}) => {
  const id = randomUUID();
  const want = { id, userId, card, productKey: cardIdentityKey(card), copy: 'any' as const };
  await api.db.insert(wantItems).values({ ...want, ...values });
  return id;
};
const jobsOf = async (name: string) =>
  (
    await api.database.query('select data from pgboss.job where name = $1 order by created_on', [
      name,
    ])
  ).map(({ data }) => (data as { itemIds: string[] }).itemIds);

describe('the cards that sellers have typed in', () => {
  it('are listed for an admin once they were published, the newest first', async () => {
    const seller = await addSeller();
    const [listed, hidden] = [
      nextCard({ player: 'Zebedee One' }),
      nextCard({ player: 'Zebedee Two' }),
    ];
    const { cardId } = await typeCard(seller, listed);
    await api.addItem(seller.sellerId, { cardId });
    const own = await typeCard(seller, hidden, false);
    const fromList = await api.addCard({ player: 'Zebedee Three' });
    const list = async (query: string) => {
      const response = await api.call(admin, 'GET', `/v1/admin/cards?${query}`);
      expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
      return response.json<{ cards: { card: CardBody }[]; next: string | null }>();
    };
    expect(await list('state=typed&q=zebedee')).toMatchObject({
      cards: [
        {
          card: { id: cardId, source: 'seller' },
          typedBy: { handle: seller.owner.handle },
          items: 2,
          published: 1,
        },
      ],
      next: null,
    });
    const first = await list('state=all&q=zebedee&limit=1');
    expect(first.cards).toMatchObject([{ card: { id: fromList }, typedBy: null, items: 0 }]);
    const second = await list(`state=all&q=zebedee&limit=1&after=${first.next}`);
    expect(second.cards.map(({ card }) => card.id)).toEqual([cardId]);
    // What a seller never published is nobody's business (D14).
    for (const response of [
      await api.call(admin, 'GET', `/v1/admin/cards/${own.cardId}`),
      await correct(own.cardId, hidden),
      await join(own.cardId, cardId),
      await join(cardId, own.cardId),
      await join(cardId, randomUUID()),
      await correct(randomUUID(), hidden),
    ]) {
      expect(codeOf(response)).toBe('404 not_found');
    }
  });

  it('show next to those that could be the same', async () => {
    const seller = await addSeller();
    const card = nextCard({ year: '1987-88', cardNumber: 'Z-77', sport: 'hockey' });
    const { cardId } = await typeCard(seller, card);
    const same = await typeCard(seller, { ...card, setName: 'Another Set', year: '1987' });
    await typeCard(seller, { ...card, cardNumber: 'Z-78' });
    await typeCard(seller, { ...card, setName: 'A Secret Set' }, false);
    expect((await get(cardId)).similar.map(({ id }) => id)).toEqual([same.cardId]);
    const nameless = nextCard({ year: '1987', cardNumber: '', sport: 'hockey', player: 'Wayne' });
    const one = await typeCard(seller, nameless);
    const other = await typeCard(seller, { ...nameless, setName: 'Another Set' });
    await typeCard(seller, { ...nameless, player: 'Mario' });
    expect((await get(one.cardId)).similar.map(({ id }) => id)).toEqual([other.cardId]);
  });
});

describe('correcting a card', () => {
  it('counts as a check, changes what everyone finds, and closes offers and bids', async () => {
    const seller = await addSeller();
    const card = nextCard({ player: 'Xylo Wrongname' });
    const { itemId, cardId } = await typeCard(seller, card);
    const offerId = await api.addOffer(itemId);
    const bidId = await api.addBid({ cardId });
    const find = async (q: string) =>
      (await api.call(undefined, 'GET', `/v1/listings?q=${q}`)).json<{
        listings: { id: string }[];
      }>().listings;
    expect(await find('wrongname')).toHaveLength(1);

    // As it is: only the source changes. The same again changes nothing at all.
    const confirmed = await correct(cardId, card);
    expect([codeOf(confirmed), confirmed.headers['cache-control']]).toEqual(['200', 'no-store']);
    expect(confirmed.json()).toMatchObject({ card: { id: cardId, source: 'admin' }, items: 1 });
    const entries = await api.db.$count(auditLog);
    expect(codeOf(await correct(cardId, card))).toBe('200');
    expect(await api.db.$count(auditLog)).toBe(entries);
    // Only spelling.
    expect(codeOf(await correct(cardId, { ...card, player: 'XYLO Wróngname' }))).toBe('200');
    expect([await statusOf(offers, offerId), await statusOf(bids, bidId)]).toEqual([
      'open',
      'open',
    ]);

    const jobs = (await jobsOf('listings.changed')).length;
    const fixed = await correct(cardId, { ...card, player: 'Tiger Woods', isRookie: true });
    expect(fixed.json()).toMatchObject({ card: { player: 'Tiger Woods', isRookie: true } });
    expect([await statusOf(offers, offerId), await statusOf(bids, bidId)]).toEqual([
      'expired',
      'expired',
    ]);
    const [bid] = await api.db.select().from(bids).where(eq(bids.id, bidId));
    expect(bid?.endedBecause).toBe('card_corrected');
    expect((await find('wrongname')).map(({ id }) => id)).not.toContain(itemId);
    expect((await find(`tiger+${card.setName.replace(' ', '+')}`)).map(({ id }) => id)).toEqual([
      itemId,
    ]);
    expect(await jobsOf('listings.changed')).toHaveLength(jobs + 1);
    const isIt = and(eq(auditLog.entityId, cardId), eq(auditLog.action, 'card.corrected'));
    const last = (await api.db.select().from(auditLog).where(isIt)).at(-1);
    expect(last).toMatchObject({
      actorId: admin.id,
      before: { player: 'XYLO Wróngname', source: 'admin' },
      after: { player: 'Tiger Woods', isRookie: true },
    });
    // It is the whole card: what is left out is not known any more.
    expect((await correct(cardId, card)).json()).toMatchObject({ card: { isRookie: null } });
    expect(codeOf(await correct(cardId, { ...card, year: 'last year' }))).toBe(
      '400 invalid_request',
    );
    expect(codeOf(await correct(cardId, { player: 'Tiger' }))).toBe('400 invalid_request');
    expect(await findWrongListings(api.database)).toEqual([]);
  });

  it('ends the bids for it also when only the sport was wrong', async () => {
    const card = nextCard();
    const { cardId } = await typeCard(await addSeller(), card);
    const bidId = await api.addBid({ cardId });
    expect(codeOf(await correct(cardId, { ...card, sport: 'football' }))).toBe('200');
    const [bid] = await api.db.select().from(bids).where(eq(bids.id, bidId));
    expect(bid).toMatchObject({ status: 'expired', endedBecause: 'card_corrected' });
  });

  it('is refused with the id of the card that has this name already', async () => {
    const seller = await addSeller();
    const [card, other] = [nextCard(), nextCard()];
    const [one, two] = [await typeCard(seller, card), await typeCard(seller, other)];
    const same = await correct(one.cardId, { ...other, setName: other.setName.toUpperCase() });
    expect(codeOf(same)).toBe('409 same_card');
    expect(namedIn(same)).toBe(two.cardId);
    // Also when the name is that of a card that was joined to another one.
    await join(two.cardId, await api.addCard({ player: 'Third' }));
    const joined = await correct(one.cardId, other);
    expect(codeOf(joined)).toBe('409 same_card');
    const [row] = await api.db.select().from(cardJoins).where(eq(cardJoins.id, two.cardId));
    expect(namedIn(joined)).toBe(row?.intoCardId);
  });

  it('keeps the name of the list, and a card next to one of a list can be confirmed', async () => {
    const seller = await addSeller();
    const card = nextCard({ player: 'Wrong Name' });
    const { cardId } = await typeCard(seller, card);
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Tiger Woods`;
    await api.call(admin, 'POST', '/v1/admin/cards/import?source=Checklist', csv);
    // The list has the number now, and the card of the seller stands next to it.
    expect((await correct(cardId, card)).json()).toMatchObject({ card: { source: 'admin' } });
    const right = await correct(cardId, { ...card, player: 'Tiger Woods' });
    expect(codeOf(right)).toBe('409 same_card');
    const listed = (await get(namedIn(right) ?? '')).card;
    expect(listed).toMatchObject({ player: 'Tiger Woods', source: 'Checklist' });
    const fixed = await correct(listed.id, { ...card, player: 'Eldrick Woods' });
    expect(fixed.json()).toMatchObject({ card: { source: 'Checklist', player: 'Eldrick Woods' } });
  });
});

describe('joining two cards', () => {
  it('moves items, bids and wants, and the old link and the old name give the other card', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    const [old, right] = [nextCard({ setName: `Wrong Set ${count}` }), nextCard()];
    const { itemId, cardId } = await typeCard(seller, old);
    const hidden = await api.addItem(other.sellerId, { cardId });
    const into = await typeCard(other, right);
    const offerId = await api.addOffer(itemId);
    const offerOfOther = await api.addOffer(into.itemId);
    const bidder = await api.addPerson();
    const [open, over, onInto] = [
      await api.addBid({ cardId, buyerId: bidder.id }),
      await api.addBid({
        cardId,
        status: 'withdrawn',
        endedBecause: 'by_bidder',
        endedAt: new Date(),
      }),
      await api.addBid({ cardId: into.cardId, buyerId: bidder.id }),
    ];
    const [fan, both] = [await api.addPerson(), await api.addPerson()];
    const wants = {
      moves: await addWant(fan.id, old, { maxPriceCents: 700 }),
      isDouble: await addWant(both.id, old),
      stays: await addWant(both.id, right, { maxPriceCents: 900 }),
      isOther: await addWant(both.id, old, { copy: 'slab', grader: 'PSA', grade: '10' }),
      anotherPlayer: await addWant(bidder.id, { ...old, player: 'Annika Sorenstam' }),
    };

    // Publishing it has sent one already.
    const told = async () =>
      (await jobsOf('listings.changed')).filter((ids) => ids.includes(itemId)).length;
    const toldBefore = await told();
    const joined = await join(cardId, into.cardId);
    expect([codeOf(joined), joined.headers['cache-control']]).toEqual(['200', 'no-store']);
    expect(joined.json()).toMatchObject({
      card: { id: into.cardId, source: 'admin' },
      items: 3,
      published: 2,
      joined: [{ id: cardId }],
    });
    expect(await Promise.all([itemId, hidden].map(cardOf))).toEqual([into.cardId, into.cardId]);
    expect(await statusOf(offers, offerId)).toBe('expired');
    expect(await statusOf(offers, offerOfOther)).toBe('open');
    const moved = await api.db.select().from(bids).where(eq(bids.cardId, into.cardId));
    expect(
      Object.fromEntries(moved.map((bid) => [bid.id, bid.endedBecause ?? bid.status])),
    ).toEqual({
      [open]: 'card_corrected',
      [over]: 'by_bidder',
      [onInto]: 'open',
    });
    const keys = [cardIdentityKey(old), cardIdentityKey(right)];
    const left = await api.db.select().from(wantItems).where(inArray(wantItems.productKey, keys));
    const isRight = { productKey: keys[1], card: right };
    expect(Object.fromEntries(left.map((want) => [want.id, want]))).toMatchObject({
      [wants.moves]: { ...isRight, maxPriceCents: 700 },
      [wants.stays]: { ...isRight, maxPriceCents: 900 },
      [wants.isOther]: { ...isRight, grader: 'PSA' },
      [wants.anotherPlayer]: { productKey: keys[0] },
    });
    expect(left).toHaveLength(4); // the double is gone

    expect(await publicCard(cardId)).toBe(into.cardId);
    const again = await typeCard(await addSeller(), old, false);
    expect(again.cardId).toBe(into.cardId);
    for (const body of [{ cardId }, { cardId: cardId.toUpperCase() }]) {
      const added = await api.call(seller.owner, 'POST', '/v1/items', body);
      expect(added.json()).toMatchObject({ card: { id: into.cardId } });
    }
    const csv = `Card ID,Sport,Brand,Year,Set,Card #,Player\n${cardId},,,,,,\n,Golf,Upper Deck,2001,${old.setName},1,Tiger Woods`;
    const imported = await api.call(seller.owner, 'POST', '/v1/items/import', csv);
    expect(imported.json()).toMatchObject({ imported: 2 });
    expect((await get(into.cardId)).items).toBe(3 + 1 + 2 + 2);

    const isIt = and(eq(auditLog.entityId, cardId), eq(auditLog.action, 'card.joined'));
    const [entry] = await api.db.select().from(auditLog).where(isIt);
    expect(entry).toMatchObject({
      actorId: admin.id,
      before: { ...old, identityKey: keys[0], source: 'seller' },
      after: { intoCardId: into.cardId },
    });
    const moves = entry?.before?.['itemIds'] as string[] | undefined;
    expect(moves?.toSorted()).toEqual([itemId, hidden].toSorted());
    expect(await told()).toBe(toldBefore + 1);
    // With the item of the other card, which the wants that have moved fit now.
    const jobs = (await jobsOf('listings.changed')).map((ids) => ids.toSorted());
    expect(jobs).toContainEqual([itemId, into.itemId].toSorted());
    const entries = JSON.stringify(await api.db.select().from(auditLog));
    for (const id of Object.values(wants)) expect(entries).not.toContain(id);

    // The same again changes nothing.
    const total = await api.db.$count(auditLog);
    expect((await join(cardId, into.cardId)).json()).toMatchObject({ card: { id: into.cardId } });
    expect(await api.db.$count(auditLog)).toBe(total);
    expect(codeOf(await join(into.cardId, into.cardId))).toBe('409 same_card');
    expect(await findWrongListings(api.database)).toEqual([]);
  });

  it('makes the open pages of its items old, so nobody saves over it', async () => {
    const seller = await addSeller();
    const { itemId, cardId } = await typeCard(seller, nextCard());
    const change = async (version: number) =>
      codeOf(
        await api.call(seller.owner, 'PATCH', `/v1/items/${itemId}`, { version, priceCents: 5 }),
      );
    const [item] = await api.db.select().from(items).where(eq(items.id, itemId));
    const version = item?.version ?? 0;
    expect(codeOf(await join(cardId, await api.addCard()))).toBe('200');
    expect(await change(version)).toBe('409 version_conflict');
    expect(await change(version + 1)).toBe('200');
  });

  it('tells nobody of the items of the other card when nobody looked for the old one', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    const [one, two] = [await typeCard(seller, nextCard()), await typeCard(other, nextCard())];
    await join(one.cardId, two.cardId);
    expect((await jobsOf('listings.changed')).at(-1)).toEqual([one.itemId]);
  });

  it('closes no offer when only the spelling is another one', async () => {
    const seller = await addSeller();
    const card = nextCard();
    const { itemId, cardId } = await typeCard(seller, card);
    const offerId = await api.addOffer(itemId);
    const into = await api.addCard({ ...card, player: 'TIGER WOODS' });
    expect(codeOf(await join(cardId, into))).toBe('200');
    expect(await statusOf(offers, offerId)).toBe('open');
  });

  it('goes on to a third one, and a seller who had typed the old name gets that one too', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    const [first, second, third] = [nextCard(), nextCard(), nextCard()];
    const quiet = await typeCard(other, first, false); // only this seller knows of it
    const ids = [];
    for (const card of [first, second, third]) ids.push((await typeCard(seller, card)).cardId);
    const [a = '', b = '', c = ''] = ids;
    await join(a, b);
    await join(b, c);
    expect([await publicCard(a), await publicCard(b)]).toEqual([c, c]);
    expect((await get(c)).joined.map(({ id }) => id).toSorted()).toEqual([a, b].toSorted());
    expect((await publish(other.owner, quiet.itemId)).json()).toMatchObject({ refused: [] });
    expect(await cardOf(quiet.itemId)).toBe(c);
    // Both ways at once: one of them is first, and then there is nothing left to join.
    const [d, e] = [await typeCard(seller, nextCard()), await typeCard(seller, nextCard())];
    const both = await Promise.all([join(d.cardId, e.cardId), join(e.cardId, d.cardId)]);
    expect(both.map(codeOf).toSorted()).toEqual(['200', '404 not_found']);
  });

  it('is known by the wrong player too when a card has no number, and asks when it has one', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    for (const [cardNumber, outcome] of [
      ['', '201'],
      ['7', '409 catalog_conflict'],
    ] as const) {
      const right = nextCard({ cardNumber, player: 'Shohei Ohtani' });
      const wrong = nextCard({ cardNumber, player: 'Shohei Otani' });
      const quiet = await typeCard(other, wrong, false);
      const [one, two] = [await typeCard(seller, wrong), await typeCard(seller, right)];
      expect(codeOf(await join(one.cardId, two.cardId))).toBe('200');
      const typed = await api.call(seller.owner, 'POST', '/v1/items', { card: wrong });
      expect(codeOf(typed)).toBe(outcome);
      const published = (await publish(other.owner, quiet.itemId)).json<{ refused: object[] }>();
      // The seller has to say which one it is, as with every other card under a number that is taken.
      expect(published.refused).toHaveLength(outcome === '201' ? 0 : 1);
      expect(typed.body).toContain(two.cardId);
    }
  });

  it('can be taken back with the SQL of the RUNBOOK', async () => {
    const seller = await addSeller();
    const [old, right] = [nextCard({ parallel: 'Zoë Gold' }), nextCard()];
    const [one, two] = [await typeCard(seller, old), await typeCard(seller, right)];
    const [before] = await api.db.select().from(cards).where(eq(cards.id, one.cardId));
    await join(one.cardId, two.cardId);
    const later = await typeCard(seller, old);
    const runbook = await readFile(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
    const undo = [...runbook.matchAll(/```sql\n(.*?)```/gs)]
      .map(([, block = '']) => block)
      .find((block) => block.includes('card.join_undone'));
    await api.database.query((undo ?? '').replaceAll('<old card id>', one.cardId));
    const [after] = await api.db.select().from(cards).where(eq(cards.id, one.cardId));
    const at = { createdAt: expect.any(Date) as Date, updatedAt: expect.any(Date) as Date };
    expect(after).toEqual({ ...before, ...at, source: 'admin' });
    expect(await Promise.all([one, two, later].map(({ itemId }) => cardOf(itemId)))).toEqual([
      one.cardId,
      two.cardId,
      two.cardId,
    ]);
    expect((await get(two.cardId)).joined).toEqual([]);
    expect((await typeCard(seller, old, false)).cardId).toBe(one.cardId);
    expect(await findWrongListings(api.database)).toEqual([]);
  });

  it('gives a list its card back, because the list knows better', async () => {
    const seller = await addSeller();
    const [old, right] = [nextCard(), nextCard()];
    const { cardId } = await typeCard(seller, old);
    const into = await typeCard(seller, right);
    await join(cardId, into.cardId);
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${old.setName},1,Tiger Woods`;
    const imported = await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', csv);
    expect(imported.json()).toMatchObject({ added: 1 });
    const typed = await typeCard(seller, old, false);
    expect(typed.cardId).not.toBe(into.cardId);
    expect(await publicCard(cardId)).toBe('404 not_found');
    expect((await get(into.cardId)).joined).toEqual([]);
  });

  it('lets a card take the name that was joined to it, and the old link still works', async () => {
    const seller = await addSeller();
    const [old, right] = [nextCard(), nextCard()];
    const [one, two] = [await typeCard(seller, old), await typeCard(seller, right)];
    await join(one.cardId, two.cardId);
    expect(codeOf(await correct(two.cardId, old))).toBe('200');
    expect(await publicCard(one.cardId)).toBe(two.cardId);
    expect((await typeCard(seller, old, false)).cardId).toBe(two.cardId);
    const third = await typeCard(seller, nextCard());
    expect(codeOf(await join(two.cardId, third.cardId))).toBe('200');
    expect([await publicCard(one.cardId), await publicCard(two.cardId)]).toEqual([
      third.cardId,
      third.cardId,
    ]);
  });

  it('starts again when an item is added while it waits, and says so when that goes on', async () => {
    const seller = await addSeller();
    const isWaiting = sql`datname = current_database() and wait_event_type = 'Lock'`;
    const look = () => api.db.execute(sql`select from pg_stat_activity where ${isWaiting}`);
    const waitFor = (waiting: number) =>
      expect.poll(async () => (await look()).rows.length, { interval: 5 }).toBe(waiting);
    /** Everyone who changes the catalog waits for this one, in the order in which they came. */
    const holdCatalog = async () => {
      const client = await pool.connect();
      await client.query('begin');
      await client.query('select pg_advisory_xact_lock(5203377145019264)');
      return client;
    };
    for (const [added, outcome] of [
      [1, '200'],
      [3, '409 busy'],
    ] as const) {
      const [one, two] = [await typeCard(seller, nextCard()), await typeCard(seller, nextCard())];
      let holder = await holdCatalog();
      const joining = join(one.cardId, two.cardId);
      const late: string[] = [];
      for (let tries = 0; tries < added; tries += 1) {
        await waitFor(1); // it has the items that were there
        late.push(await api.addItem(seller.sellerId, { cardId: one.cardId, visibility: 'live' }));
        const next = holdCatalog();
        await waitFor(2);
        await holder.query('commit');
        holder.release();
        holder = await next;
      }
      await holder.query('commit');
      holder.release();
      expect(codeOf(await joining)).toBe(outcome);
      const isIt = and(eq(auditLog.entityId, one.cardId), eq(auditLog.action, 'card.joined'));
      const [entry] = await api.db.select().from(auditLog).where(isIt);
      const moved = (entry?.before?.['itemIds'] ?? []) as string[];
      expect(moved.toSorted()).toEqual(outcome === '200' ? [one.itemId, ...late].toSorted() : []);
    }
  });

  it('knows every table that points to a card, and so does what forgets unused ones', async () => {
    const references = await api.database.query(`
      select c.conrelid::regclass || '.' || a.attname as name
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = 'app.cards'::regclass order by 1`);
    // A new table needs a line here, one in joinCards(), and one in forgetUnusedCards().
    const POINTS: Record<string, (seller: Seller, cardId: string) => Promise<unknown>> = {
      'app.bids.card_id': (_seller, cardId) => api.addBid({ cardId }),
      'app.card_joins.into_card_id': async (seller, cardId) =>
        join((await typeCard(seller, nextCard())).cardId, cardId),
      'app.items.card_id': ({ sellerId }, cardId) => api.addItem(sellerId, { cardId }),
    };
    expect(references.map(({ name }) => name)).toEqual(Object.keys(POINTS));
    for (const [name, point] of Object.entries(POINTS)) {
      const seller = await addSeller();
      const card = nextCard();
      const { itemId, cardId } = await typeCard(seller, card);
      await point(seller, cardId);
      await api.db.delete(items).where(eq(items.id, itemId));
      // Whoever types a card makes room first: what sellers typed in and nobody uses is deleted.
      const typed = await typeCard(await addSeller(), card, false);
      expect([name, typed.cardId]).toEqual([name, cardId]);
      const { cardId: into } = await typeCard(seller, nextCard());
      expect([name, codeOf(await join(cardId, into))]).toEqual([name, '200']);
      expect([name, await publicCard(cardId)]).toEqual([name, into]);
    }
    expect(api.reportError).not.toHaveBeenCalled();
  });
});

/** As POST /bids and POST /bids/{id}/accept lock: the person, the card, the bid. And the item, and then the bid. */
const placeBid = (buyerId: string, cardId: string) =>
  withTransaction(pool, async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, buyerId)).for(USER_LOCK);
    const [card] = await tx
      .select({ id: cards.id })
      .from(cards)
      .where(isCard(cardId))
      .for('key share');
    if (card === undefined) return undefined;
    const slab = { grader: 'PSA', grade: '9' } as const;
    const terms = {
      title: 'A card',
      amountCents: 500,
      isAnonymous: true,
      paymentMethodRef: 'pm_1',
    };
    const [bid] = await tx
      .insert(bids)
      .values({
        buyerId,
        cardId: card.id,
        ...slab,
        ...terms,
        expiresAt: new Date(Date.now() + DAY),
      })
      .onConflictDoNothing()
      .returning({ id: bids.id });
    return bid?.id;
  });
const acceptBid = (itemId: string, bidId: string) =>
  withTransaction(pool, async (tx: Transaction) => {
    const item = await lockItem(tx, itemId);
    const fits = and(eq(bids.id, bidId), sql`${bids.cardId} = ${item?.cardId ?? null}`);
    const [bid] = await tx
      .select({ id: bids.id })
      .from(bids)
      .where(and(eq(bids.status, 'open'), fits))
      .for('update');
    if (bid === undefined) return 0;
    const accepted = { status: 'accepted', endedAt: new Date() } as const;
    await tx.update(bids).set(accepted).where(eq(bids.id, bid.id));
    await tx.update(items).set({ saleState: 'reserved' }).where(eq(items.id, itemId));
    return 1;
  });

it('joins 100 times while others add, publish, bid, accept and correct, without a deadlock', async () => {
  const sellers = [await addSeller(), await addSeller(), await addSeller()];
  const [startsAt, endsAt] = [new Date(Date.now() - DAY / 24), new Date(Date.now() + DAY / 24)];
  const showId = await api.addShow({ startsAt, endsAt });
  for (const { sellerId } of sellers) await api.addBooth(showId, sellerId);
  const buyers = await Promise.all(Array.from({ length: 4 }, () => api.addPerson()));
  const [a, b, c] = sellers;
  if (a === undefined || b === undefined || c === undefined) throw new Error('No sellers');
  const slab = { grader: 'PSA', grade: '9' } as const;
  const done: Record<string, number> = {};
  for (let round = 0; round < 100; round += 1) {
    const [old, right] = [nextCard(), nextCard()];
    const [one, two] = [await typeCard(a, old), await typeCard(b, right)];
    const add = async ({ sellerId }: Seller, visibility: 'live' | 'private') => {
      const certNumber = String(10_000_000 + round * 10 + (count += 1));
      return api.addItem(sellerId, { cardId: one.cardId, ...slab, certNumber, visibility });
    };
    const [live, quiet, sold] = [
      await add(a, 'live'),
      await add(b, 'private'),
      await add(c, 'live'),
    ];
    const offerId = await api.addOffer(live, { buyerId: buyers[0]?.id ?? '' });
    const bidId = await api.addBid({
      cardId: one.cardId,
      grade: '9',
      buyerId: buyers[1]?.id ?? '',
    });
    await Promise.all(buyers.map(({ id }) => addWant(id, round % 2 === 0 ? old : right)));
    const answers = {
      join: join(one.cardId, two.cardId),
      add: api.call(b.owner, 'POST', '/v1/items', { cardId: one.cardId }),
      type: api.call(c.owner, 'POST', '/v1/items', { card: old }),
      publish: publish(b.owner, quiet),
      offer: api.call(buyers[2], 'POST', `/v1/items/${live}/offers`, {
        channel: 'booth',
        amountCents: 100,
      }),
      accept: api.call(a.owner, 'POST', `/v1/offers/${offerId}/accept`),
      correct: correct(two.cardId, { ...right, player: 'Eldrick Woods' }),
      edit: api.call(a.owner, 'PATCH', `/v1/items/${one.itemId}`, { version: 2, priceCents: 700 }),
      remove: api.call(admin, 'POST', `/v1/admin/items/${sold}/removal`, {
        reason: 'fake',
        note: 'x',
      }),
    };
    const [placed, , accepted] = await Promise.all([
      placeBid(buyers[3]?.id ?? '', one.cardId),
      placeBid(buyers[2]?.id ?? '', two.cardId),
      acceptBid(sold, bidId),
      ...Object.values(answers),
    ]);
    for (const [name, waiting] of Object.entries(answers)) {
      const { statusCode } = await waiting;
      expect([name, statusCode < 500]).toEqual([name, true]);
      if (statusCode < 300) done[name] = (done[name] ?? 0) + 1;
    }
    if (placed !== undefined) done['bid'] = (done['bid'] ?? 0) + 1;
    if (accepted > 0) done['acceptBid'] = (done['acceptBid'] ?? 0) + 1;
    expect(codeOf(await answers.join)).toBe('200');
    // Nothing points to the old card, and none of its bids can be accepted any more.
    const rest = await api.db.select().from(cards).where(eq(cards.id, one.cardId));
    expect(rest).toEqual([]);
    const isOfOld = eq(wantItems.productKey, cardIdentityKey(old));
    expect(await api.db.$count(wantItems, isOfOld)).toBe(0);
    const [present] = await api.db.select().from(bids).where(eq(bids.id, bidId));
    expect(present?.status).not.toBe('open');
  }
  expect(done).toMatchObject({ join: 100 });
  for (const name of [
    'add',
    'type',
    'publish',
    'accept',
    'correct',
    'bid',
    'acceptBid',
    'remove',
  ]) {
    expect([name, (done[name] ?? 0) > 0]).toEqual([name, true]);
  }
  expect(await findWrongListings(api.database)).toEqual([]);
  expect(api.reportError).not.toHaveBeenCalled();
}, 60_000);
