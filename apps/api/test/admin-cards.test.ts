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
/** The old name was a mistake, unless the body says something else. */
const correct = (cardId: string, body: object) =>
  api.call(admin, 'PATCH', `/v1/admin/cards/${cardId}`, { oldNameExists: false, ...body });
/** The other card that a refusal names. */
const namedIn = (response: Awaited<ReturnType<typeof correct>>) =>
  response
    .json<{ error: { details?: { path: string; issue: string }[] } }>()
    .error.details?.find(({ path }) => path === '/cardId')?.issue;
const join = (cardId: string, intoCardId: string, oldNameExists = false) =>
  api.call(admin, 'POST', `/v1/admin/cards/${cardId}/join`, { intoCardId, oldNameExists });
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
const wantOf = async (id: string) =>
  (await api.db.select().from(wantItems).where(eq(wantItems.id, id)))[0];
const auditOf = (cardId: string) =>
  api.db.select().from(auditLog).where(eq(auditLog.entityId, cardId)).orderBy(auditLog.createdAt);
/** Whose names the last change of this card has freed. */
const freedBy = async (cardId: string) =>
  ((await auditOf(cardId)).at(-1)?.after?.['freedNamesOf'] as string[] | undefined)?.toSorted();
const joinOf = async (cardId: string) =>
  (await api.db.select().from(cardJoins).where(eq(cardJoins.id, cardId)))[0];
/** What a person with access to the database does. */
async function takeBack(cardId: string) {
  const runbook = await readFile(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');
  const undo = [...runbook.matchAll(/```sql\n(.*?)```/gs)]
    .map(([, block = '']) => block)
    .find((block) => block.includes('card.join_undone'));
  await api.database.query((undo ?? '').replaceAll('<old card id>', cardId));
}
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

  it('closes nothing when a card is called a rookie, and all when it was a parallel of it', async () => {
    const seller = await addSeller();
    const card = nextCard({ cardNumber: '' }); // then the name of the one is how that of the other begins
    const { itemId, cardId } = await typeCard(seller, card);
    const offerId = await api.addOffer(itemId);
    const bidId = await api.addBid({ cardId });
    const states = async () => [await statusOf(offers, offerId), await statusOf(bids, bidId)];
    const rookie = await correct(cardId, { ...card, isRookie: true });
    expect(rookie.json()).toMatchObject({ card: { isRookie: true } });
    expect(await states()).toEqual(['open', 'open']);
    const parallel = { ...card, isRookie: true, parallel: 'Gold', oldNameExists: false };
    expect(codeOf(await correct(cardId, parallel))).toBe('200');
    expect(await states()).toEqual(['expired', 'expired']);
  });

  it('asks whether there is a card with the old name too, and changes nothing before it knows', async () => {
    const seller = await addSeller();
    const card = nextCard();
    const { itemId, cardId } = await typeCard(seller, card);
    const [offerId, bidId] = [await api.addOffer(itemId), await api.addBid({ cardId })];
    const wantId = await addWant((await api.addPerson()).id, card);
    const read = async () => [
      await get(cardId),
      await wantOf(wantId),
      await statusOf(offers, offerId),
      await statusOf(bids, bidId),
      await auditOf(cardId),
      await jobsOf('listings.changed'),
    ];
    const before = await read();
    for (const change of [
      { sport: 'football' },
      { year: '2002' },
      { brand: 'Topps' },
      { setName: 'Another Set' },
      { insertName: 'Gold Stars' },
      { cardNumber: '2' },
      { cardNumber: '' },
      { variation: 'Image Variation' },
      { parallel: 'Gold' },
    ]) {
      const refused = await correct(cardId, { ...card, ...change, oldNameExists: undefined });
      expect([change, codeOf(refused)]).toEqual([change, '400 invalid_request']);
      expect(refused.json()).toMatchObject({
        error: { details: [{ path: '/oldNameExists', issue: 'required' }] },
      });
    }
    expect(await read()).toEqual(before);

    // The number says which card it is, so whoever looks for it finds it under its right name, whatever was said.
    for (const [player, oldNameExists] of [
      ['Tiger Wood', undefined],
      ['Eldrick Woods', true],
    ] as const) {
      expect(codeOf(await correct(cardId, { ...card, player, oldNameExists }))).toBe('200');
      expect((await wantOf(wantId))?.card).toEqual({ ...card, player });
    }
    // Without a number the player says it.
    const nameless = await typeCard(seller, nextCard({ cardNumber: '' }));
    const { card: known } = await get(nameless.cardId);
    const { id: _id, source: _source, ...same } = known;
    const other = { ...same, makerCode: undefined, player: 'Phil Mickelson' };
    const asked = await correct(nameless.cardId, { ...other, oldNameExists: undefined });
    expect(codeOf(asked)).toBe('400 invalid_request');
    expect(codeOf(await correct(nameless.cardId, { ...other, oldNameExists: true }))).toBe('200');
  });

  it.each([true, false])(
    'writes down whether there is a card with the old name too: %s',
    async (oldNameExists) => {
      const card = nextCard();
      const { cardId } = await typeCard(await addSeller(), card);
      const fan = await api.addPerson();
      const wants = [
        await addWant(fan.id, card, { maxPriceCents: 700 }),
        await addWant(fan.id, { ...card, player: 'Annika Sorenstam' }, { copy: 'raw' }),
      ] as const;
      const before = await Promise.all(wants.map(wantOf));
      const gold = { ...card, parallel: 'Gold' };
      expect(codeOf(await correct(cardId, { ...gold, oldNameExists }))).toBe('200');
      const entries = await auditOf(cardId);
      expect(entries).toMatchObject([
        { action: 'card.corrected', before: card, after: { ...gold, oldNameExists } },
      ]);
      for (const id of wants) expect(JSON.stringify(entries)).not.toContain(id);
      const moved = { card: gold, productKey: cardIdentityKey(gold) };
      const time = { updatedAt: expect.any(Date) as Date };
      expect(await Promise.all(wants.map(wantOf))).toEqual([
        oldNameExists ? before[0] : { ...before[0], ...moved, ...time },
        before[1],
      ]);
    },
  );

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

  it('asks nothing about a card next to one of a list when its number stays the same', async () => {
    const card = nextCard({ player: 'Wrong Name' });
    const { cardId } = await typeCard(await addSeller(), card);
    const wantId = await addWant((await api.addPerson()).id, card);
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Tiger Woods`;
    await api.call(admin, 'POST', '/v1/admin/cards/import?source=Checklist', csv);
    const right = { ...card, player: 'Phil Mickelson' };
    const refused = await correct(cardId, { ...right, oldNameExists: undefined });
    expect(codeOf(refused)).toBe('409 same_card');
    // The list was wrong about its number.
    const listed = { ...card, player: 'Tiger Woods', cardNumber: '2' };
    expect(codeOf(await correct(namedIn(refused) ?? '', listed))).toBe('200');
    expect(codeOf(await correct(cardId, { ...right, oldNameExists: undefined }))).toBe('200');
    expect(await wantOf(wantId)).toMatchObject({ card: right, productKey: cardIdentityKey(card) });
  });
});

describe('a card next to one of a list that had the wrong number', () => {
  it('gets the number when it is confirmed after the one of the list has left it', async () => {
    const seller = await addSeller();
    const card = nextCard();
    const { cardId } = await typeCard(seller, card);
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Annika Sorenstam`;
    await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', csv);
    const keyOf = async () =>
      (await api.db.select().from(cards).where(eq(cards.id, cardId)))[0]?.identityKey;
    const [key, asideKey] = [cardIdentityKey(card), `${cardIdentityKey(card)}|${cardId}`];
    const [listed] = await api.db.select().from(cards).where(eq(cards.identityKey, key));
    const right = nextCard({ player: 'Annika Sorenstam' });
    const other = await typeCard(seller, right);

    expect(codeOf(await correct(cardId, card))).toBe('200');
    expect(await keyOf()).toBe(asideKey);
    // As long as the number leads to the other card, it belongs to that one.
    expect(codeOf(await join(listed?.id ?? '', other.cardId))).toBe('200');
    expect(codeOf(await correct(cardId, { ...card, isRookie: true }))).toBe('200');
    expect(await keyOf()).toBe(asideKey);

    expect(
      codeOf(await correct(other.cardId, { ...right, parallel: 'Gold', oldNameExists: true })),
    ).toBe('200');
    expect(codeOf(await correct(cardId, { ...card, isRookie: true }))).toBe('200');
    expect(await keyOf()).toBe(key);
    expect((await typeCard(seller, card, false)).cardId).toBe(cardId);
  });

  it.each(['corrected', 'joined'])(
    'has to be joined when only the player of the list was wrong and was %s',
    async (how) => {
      const seller = await addSeller();
      const card = nextCard();
      const { cardId } = await typeCard(seller, card);
      const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Annika Sorenstam`;
      await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', csv);
      const isListed = eq(cards.identityKey, cardIdentityKey(card));
      const [listed] = await api.db.select().from(cards).where(isListed);
      const listedId = listed?.id ?? '';
      expect(codeOf(await correct(cardId, card))).toBe('200'); // the two have different players
      const sameId = how === 'corrected' ? listedId : (await typeCard(seller, nextCard())).cardId;
      const fixed = await (how === 'corrected' ? correct(listedId, card) : join(listedId, sameId));
      expect(codeOf(fixed)).toBe('200');

      const same = await correct(cardId, { ...card, player: 'WOODS, TIGER' });
      expect([codeOf(same), namedIn(same)]).toEqual(['409 same_card', sameId]);
      expect(codeOf(await join(cardId, sameId))).toBe('200');
      expect((await typeCard(seller, card, false)).cardId).toBe(sameId);
    },
  );

  it('gets the number also when another seller has it for a card that only they see', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    const card = nextCard();
    const { cardId } = await typeCard(seller, card);
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Annika Sorenstam`;
    await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', csv);
    const key = cardIdentityKey(card);
    const [listed] = await api.db.select().from(cards).where(eq(cards.identityKey, key));
    const right = nextCard({ player: 'Annika Sorenstam' });
    expect(codeOf(await correct(listed?.id ?? '', right))).toBe('200');
    const hidden = { ...card, player: 'Phil Mickelson', sellerId: other.sellerId };
    const hiddenId = await api.addCard({ ...hidden, source: 'seller', identityKey: key });
    const answer = await correct(cardId, card);
    expect(codeOf(answer)).toBe('200');
    expect(answer.body).not.toContain(hiddenId); // nobody learns of it, also no admin
    const [row] = await api.db.select().from(cards).where(eq(cards.id, cardId));
    expect(row?.identityKey).toBe(key);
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
      after: { intoCardId: into.cardId, oldNameExists: false },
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

  it('leaves the old name free when there is a card with it too, and wants stay as they are', async () => {
    const [seller, other] = [await addSeller(), await addSeller()];
    const old = nextCard();
    const gold = { ...old, parallel: 'Gold' };
    const { itemId, cardId } = await typeCard(seller, old);
    const hidden = await api.addItem(other.sellerId, { cardId });
    const into = await typeCard(other, gold);
    const [bidId, fan] = [await api.addBid({ cardId }), await api.addPerson()];
    const wants = [
      await addWant(fan.id, old, { maxPriceCents: 700 }),
      await addWant(fan.id, gold),
      await addWant((await api.addPerson()).id, old),
    ];
    const before = await Promise.all(wants.map(wantOf));

    // It cannot be left out.
    const path = `/v1/admin/cards/${cardId}/join`;
    const refused = await api.call(admin, 'POST', path, { intoCardId: into.cardId });
    expect(codeOf(refused)).toBe('400 invalid_request');
    expect([await joinOf(cardId), await auditOf(cardId)]).toEqual([undefined, []]);
    expect(await cardOf(itemId)).toBe(cardId);

    expect((await join(cardId, into.cardId, true)).json()).toMatchObject({
      card: { id: into.cardId },
      items: 3,
      joined: [{ id: cardId }],
    });
    expect(await Promise.all([itemId, hidden].map(cardOf))).toEqual([into.cardId, into.cardId]);
    const [bid] = await api.db.select().from(bids).where(eq(bids.id, bidId));
    expect(bid).toMatchObject({ cardId: into.cardId, endedBecause: 'card_corrected' });
    expect(await publicCard(cardId)).toBe(into.cardId);
    expect(await Promise.all(wants.map(wantOf))).toEqual(before);
    // Only for those who looked for the gold one all along.
    expect((await jobsOf('listings.changed')).at(-1)).toEqual([itemId]);
    const read = async () => [
      await get(into.cardId),
      await Promise.all(wants.map(wantOf)),
      await joinOf(cardId),
      await api.db.$count(auditLog),
      await jobsOf('listings.changed'),
    ];
    const after = await read();
    expect(after[2]).toMatchObject({ identityKey: `${cardIdentityKey(old)}|${cardId}` });
    expect(await auditOf(cardId)).toMatchObject([
      { before: old, after: { intoCardId: into.cardId, oldNameExists: true } },
    ]);
    // The same again changes nothing, and neither does the other answer.
    for (const oldNameExists of [true, false]) {
      const again = await join(cardId, into.cardId, oldNameExists);
      expect(again.json()).toMatchObject({ card: { id: into.cardId } });
      expect(await read()).toEqual(after);
    }

    const third = await addSeller();
    const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${old.setName},1,Tiger Woods`;
    const imported = await api.call(third.owner, 'POST', '/v1/items/import', csv);
    expect(imported.json()).toMatchObject({ imported: 1 });
    const real = await typeCard(third, old);
    expect(real.cardId).not.toBe(into.cardId);
    expect((await typeCard(seller, old)).cardId).toBe(real.cardId);
    expect([await publicCard(cardId), (await get(into.cardId)).items]).toEqual([into.cardId, 3]);
    expect((await get(real.cardId)).items).toBe(3);
    // A list has the base card too, and that does not take the old link away.
    const list = await api.call(admin, 'POST', '/v1/admin/cards/import?source=List', csv);
    expect(list.json()).toMatchObject({ confirmed: 1 });
    expect(await publicCard(cardId)).toBe(into.cardId);
    expect(await findWrongListings(api.database)).toEqual([]);
  });

  it('changes nothing when it is asked again with the other answer', async () => {
    const seller = await addSeller();
    const [old, right] = [nextCard(), nextCard()];
    const [one, two] = [await typeCard(seller, old), await typeCard(seller, right)];
    const wantId = await addWant((await api.addPerson()).id, old);
    await join(one.cardId, two.cardId);
    const read = async () => [
      await wantOf(wantId),
      await joinOf(one.cardId),
      await auditOf(one.cardId),
    ];
    const before = await read();
    expect(codeOf(await join(one.cardId, two.cardId, true))).toBe('200');
    expect(await read()).toEqual(before);
    expect((await typeCard(seller, old, false)).cardId).toBe(two.cardId);
  });

  it.each(['corrected', 'joined'])(
    'leads nobody to a gold card by a mistake in the name of the base card, once it was %s',
    async (how) => {
      const seller = await addSeller();
      const [misspelled, base] = [nextCard({ setName: `Sett ${count}` }), nextCard()];
      const gold = { ...base, parallel: 'Gold' };
      const [one, two] = [await typeCard(seller, misspelled), await typeCard(seller, base)];
      await join(one.cardId, two.cardId);
      expect((await typeCard(seller, misspelled, false)).cardId).toBe(two.cardId);
      // What we took for the base card is the gold one.
      const goldId = how === 'joined' ? (await typeCard(seller, gold)).cardId : two.cardId;
      const answer = await (how === 'joined'
        ? join(two.cardId, goldId, true)
        : correct(two.cardId, { ...gold, oldNameExists: true }));
      expect(codeOf(answer)).toBe('200');
      // A person needs this to undo it.
      const freed = how === 'joined' ? [one.cardId, two.cardId] : [one.cardId];
      expect(await freedBy(two.cardId)).toEqual(freed.toSorted());
      const typed = await Promise.all([misspelled, base].map((card) => typeCard(seller, card)));
      expect(typed.map(({ cardId }) => cardId)).not.toContain(goldId);
      expect([await publicCard(one.cardId), await publicCard(two.cardId)]).toEqual([
        goldId,
        goldId,
      ]);
      // It stays free, also when the card gets another name once more.
      const last = { ...gold, parallel: 'Gold Refractor', oldNameExists: true };
      expect(codeOf(await correct(goldId, last))).toBe('200');
      const key = `${cardIdentityKey(misspelled)}|${one.cardId}`;
      expect(await joinOf(one.cardId)).toMatchObject({ identityKey: key, intoCardId: goldId });
      expect(await freedBy(goldId)).toEqual([]);
    },
  );

  it.each([true, false])(
    'keeps the old names when both have one number, whatever is said: %s',
    async (oldNameExists) => {
      const seller = await addSeller();
      const [misspelled, card] = [nextCard({ setName: `Sett ${count}` }), nextCard()];
      const [one, two] = [await typeCard(seller, misspelled), await typeCard(seller, card)];
      const csv = `Sport,Brand,Year,Set,Card #,Player\nGolf,Upper Deck,2001,${card.setName},1,Tigre Woods`;
      await api.call(admin, 'POST', '/v1/admin/cards/import?source=Checklist', csv);
      await join(one.cardId, two.cardId);
      const isListed = eq(cards.identityKey, cardIdentityKey(card));
      const [listed] = await api.db.select().from(cards).where(isListed);
      if (listed === undefined) throw new Error('The list has no card');
      expect(codeOf(await correct(listed.id, card))).toBe('200');
      expect(codeOf(await join(two.cardId, listed.id, oldNameExists))).toBe('200');
      const typed = await Promise.all([misspelled, card].map((name) => typeCard(seller, name)));
      expect(typed.map(({ cardId }) => cardId)).toEqual([listed.id, listed.id]);
      const [entry] = await auditOf(two.cardId);
      expect(entry?.after).toEqual({ intoCardId: listed.id, oldNameExists, freedNamesOf: [] });
    },
  );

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

  it.each([false, true])('can be taken back with the SQL of the RUNBOOK: %s', async (isFree) => {
    const seller = await addSeller();
    const [old, right] = [nextCard({ parallel: 'Zoë Gold' }), nextCard()];
    const [one, two] = [await typeCard(seller, old), await typeCard(seller, right)];
    const [before] = await api.db.select().from(cards).where(eq(cards.id, one.cardId));
    await join(one.cardId, two.cardId, isFree);
    const later = isFree ? two : await typeCard(seller, old);
    await takeBack(one.cardId);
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

  it.each([false, true])('can be taken back one by one, the last one first: %s', async (isFree) => {
    const seller = await addSeller();
    const [x, y, z, w] = [
      await typeCard(seller, nextCard()),
      await typeCard(seller, nextCard()),
      await typeCard(seller, nextCard()),
      await typeCard(seller, nextCard()),
    ];
    const chain = [x, y, z, w];
    await join(x.cardId, y.cardId, isFree);
    await join(y.cardId, z.cardId, isFree);
    await join(z.cardId, w.cardId, isFree);
    const where = async () => ({
      links: await Promise.all(chain.map(({ cardId }) => publicCard(cardId))),
      items: await Promise.all(chain.map(({ itemId }) => cardOf(itemId))),
    });
    for (const [last, expected] of [
      [z, [z, z, z, w]],
      [y, [y, y, z, w]],
      [x, [x, y, z, w]],
    ] as const) {
      await takeBack(last.cardId);
      const ids = expected.map(({ cardId }) => cardId);
      expect(await where()).toEqual({ links: ids, items: ids });
    }
  });

  it.each([
    ['before', false],
    ['before', true],
    ['between', false],
    ['between', true],
  ])(
    'the wrong way round can be taken back, and the right way too: a third card stays (joined %s, %s)',
    async (when, isFree) => {
      const seller = await addSeller();
      const old = nextCard();
      const [x, a, b] = [
        await typeCard(seller, old),
        await typeCard(seller, nextCard()),
        await typeCard(seller, nextCard()),
      ];
      const joinThird = async () => {
        expect(codeOf(await join(x.cardId, a.cardId, isFree))).toBe('200');
      };
      if (when === 'before') await joinThird();
      expect(codeOf(await join(a.cardId, b.cardId))).toBe('200');
      await takeBack(a.cardId);
      if (when === 'between') await joinThird();
      expect(codeOf(await join(b.cardId, a.cardId))).toBe('200');
      await takeBack(b.cardId);

      const cardIds = [a.cardId, a.cardId, b.cardId];
      const all = [x, a, b];
      expect(await Promise.all(all.map(({ cardId }) => publicCard(cardId)))).toEqual(cardIds);
      expect(await Promise.all(all.map(({ itemId }) => cardOf(itemId)))).toEqual(cardIds);
      const typed = await typeCard(await addSeller(), old, false);
      expect(typed.cardId).not.toBe(b.cardId);
      expect(typed.cardId === a.cardId).toBe(!isFree);
      expect(await findWrongListings(api.database)).toEqual([]);
    },
  );

  it('gets its name back also when that leads to a third card by then', async () => {
    const seller = await addSeller();
    const old = nextCard({ parallel: 'Gold' });
    const [one, two, three] = [
      await typeCard(seller, old),
      await typeCard(seller, nextCard()),
      await typeCard(seller, nextCard()),
    ];
    await join(one.cardId, two.cardId, true);
    const base = await typeCard(seller, old);
    await join(base.cardId, three.cardId);
    await takeBack(one.cardId);
    expect((await typeCard(seller, old, false)).cardId).toBe(one.cardId);
    expect(await publicCard(base.cardId)).toBe(three.cardId);
    expect(codeOf(await join(one.cardId, two.cardId))).toBe('200');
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
    expect(await freedBy(two.cardId)).toEqual([one.cardId]);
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
    const look = () => api.asOwner.execute(sql`select from pg_stat_activity where ${isWaiting}`);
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
});
