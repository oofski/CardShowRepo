import { businessConfig } from '@app/config';
import {
  auditLog,
  createDatabase,
  type Database,
  follows,
  items,
  lockItem,
  messages,
  offers,
  rememberMatches,
  saleStateNow,
  threads,
  type Transaction,
  USER_LOCK,
  users,
  wantItems,
  withTransaction,
  writeAudit,
} from '@app/db';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { loadAccount } from '../accounts.ts';
import { HttpError } from '../errors.ts';
import { addFollow } from '../follows.ts';
import { changeItem, lockSeller } from '../items.ts';
import { writeAboutItem, writeMessage } from '../messages.ts';
import { acceptOffer, counterOffer, createOffer, findHoldsOf, isOpen } from '../offers.ts';
import type { Scene } from './filler.ts';
import {
  addHearts,
  addToLists,
  crowdIds,
  isCounted,
  isHeartOfCrowd,
  type Offered,
} from './neighborhood.ts';
import { type Deal, OWN_WANTS, WATCH_OWN } from './neighbors.ts';
import { lockExamples } from './shop.ts';

// What the two people of an admin find (D80). Offers and holds end by the clock, so there are new ones as soon as none waits
// any more. Everything else comes once: what a tester has changed, answered or taken away stays as they have left it.

type Reader = Pick<Database, 'select' | '$count'>;

const load = async (tx: Transaction, userId: string) => {
  const account = await loadAccount(tx, userId);
  if (account === undefined) throw new Error('This person is not in the test world');
  return account;
};

/**
 * Tries one after the other until the rules of the app let one through. Each of them is a transaction of its own, so nothing is
 * left of one that they refuse, such as an offer for a card that somebody else holds.
 */
async function takeFirst<T>(
  pool: Pool,
  all: readonly T[],
  work: (tx: Transaction, one: T) => Promise<void>,
): Promise<void> {
  for (const one of all) {
    try {
      await withTransaction(pool, (tx) => work(tx, one));
      return;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
    }
  }
}

// The lists of the buyer. Whoever takes something off them leaves no trace, so the history says that it was there.

const LISTS = { hearts: 'testing.hearts_added', wants: 'testing.wants_added' } as const;
type List = keyof typeof LISTS;

const hadList = async (db: Reader, userId: string, list: List) =>
  (await db.$count(
    auditLog,
    and(
      eq(auditLog.entity, 'user'),
      eq(auditLog.entityId, userId),
      eq(auditLog.action, LISTS[list]),
    ),
  )) > 0;

/** Once for each buyer, also when two phones begin at the same moment. */
async function addList(
  pool: Pool,
  userId: string,
  list: List,
  work: (tx: Transaction) => Promise<void>,
): Promise<void> {
  if (await hadList(createDatabase(pool), userId, list)) return;
  await withTransaction(pool, async (tx) => {
    await lockExamples(tx, `lists of ${userId}`);
    if (await hadList(tx, userId, list)) return;
    await work(tx);
    const action = LISTS[list];
    await writeAudit(tx, { actorId: null, action, entity: 'user', entityId: userId });
  });
}

/** Hearts for some cards of the neighbors. Two of these have got another price since. */
export async function addHeartsOf(scene: Scene): Promise<void> {
  const { pool, neighbors, buyerId } = scene;
  await addList(pool, buyerId, 'hearts', async (tx) => {
    // Before the items, as whoever taps a heart does.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, buyerId)).for(USER_LOCK);
    const heart = ({ itemId }: Offered) =>
      addFollow(tx, { id: buyerId, memberships: [] }, { itemId });
    for (const one of neighbors) {
      if (one.task === undefined || !('watched' in one.task)) continue;
      const { was } = one.task;
      if (was === undefined) await heart(one);
      else await atPrice(tx, scene, one, was, () => heart(one));
    }
  });
}

/**
 * Does something while a card has its price of before, and then the neighbor changes it as a seller does. So the first price
 * and the change are true, for each buyer who comes. Nobody else sees the price of before, because it is one transaction. But
 * a low one would end the offers that are higher, so with one of these the card keeps the price that it has.
 */
async function atPrice(
  tx: Transaction,
  { jobs, payments }: Scene,
  { itemId, sellerId, ownerId, priceCents }: Offered,
  before: number,
  work: () => Promise<unknown>,
): Promise<void> {
  await lockSeller(tx, sellerId);
  const item = await lockItem(tx, itemId);
  const isHigher = and(eq(offers.itemId, itemId), isOpen, gt(offers.amountCents, before));
  if (item?.saleState !== 'available' || (await tx.$count(offers, isHigher)) > 0) {
    await work();
    return;
  }
  const author = { sellerId, userId: ownerId };
  const change = (version: number, cents: number) =>
    changeItem(tx, { jobs, payments }, author, itemId, { version, priceCents: cents });
  await change(item.version, before);
  await work();
  await change(item.version + 1, priceCents);
}

/** Some of the cards for their want list. What a tester of before looks for already stays as it is. */
export async function addWantsOf({ pool, neighbors, buyerId }: Scene): Promise<void> {
  const wants = OWN_WANTS.map((want) => ({ ...want, userIds: [buyerId] }));
  let added: string[] = [];
  await addList(pool, buyerId, 'wants', async (tx) => {
    added = await addToLists(tx, neighbors, wants);
  });
  if (added.length > 0)
    await withTransaction(pool, (tx) => rememberMatches(tx, inArray(wantItems.id, added)));
}

// Offers and holds.

/** Whole dollars, and steps of five for what costs more. */
function partOf(priceCents: number, percent: number): number {
  const step = priceCents >= 10_000 ? 500 : 100;
  return Math.max(100, Math.round((priceCents * percent) / 100 / step) * step);
}
const FIRST_OFFER: Record<Deal, number> = { countered: 84, offered: 88, held: 92 };
const COUNTEROFFER = 95;

// They stay for days, at a show that never closes. So they name no time, and the first one says which price it means: the
// conversation shows no offer.
const messageToBuyer = (cents: number) =>
  `The best I can do is $${(cents / 100).toLocaleString('en-US')}. Come by the booth and have a look.`;
const MESSAGE_TO_SELLER = 'Hi, what would you take for this one? I can come by your booth.';

/** Whether one of them runs already, from an example or by the tester. */
async function runs(db: Reader & Pick<Database, 'execute'>, deal: Deal, buyerId: string) {
  if (deal === 'held') return (await findHoldsOf(db, buyerId)).length > 0;
  const madeBy = deal === 'countered' ? 'seller' : 'buyer';
  const isOne = and(eq(offers.buyerId, buyerId), eq(offers.madeBy, madeBy), isOpen);
  return (await db.$count(offers, isOne)) > 0;
}

/** One offer that a neighbor has countered, one that waits for the answer of a neighbor, and one card on hold at a booth. */
export async function addDealsOf(scene: Scene): Promise<void> {
  const { pool, jobs, payments, neighbors, buyerId } = scene;
  const db = createDatabase(pool);
  for (const deal of ['countered', 'offered', 'held'] as const) {
    if (await runs(db, deal, buyerId)) continue;
    const all = neighbors.filter(({ task }) => task && 'deal' in task && task.deal === deal);
    await takeFirst(pool, await inTurn(db, all, buyerId), async (tx, one) => {
      const { itemId, ownerId, priceCents } = one;
      await lockExamples(tx, `deals of ${buyerId}`);
      if (await runs(tx, deal, buyerId)) return;
      const amountCents = partOf(priceCents, FIRST_OFFER[deal]);
      const terms = { channel: 'booth', amountCents } as const;
      const { offerId } = await createOffer(tx, await load(tx, buyerId), itemId, terms, null);
      if (deal === 'offered') return;
      const seller = await load(tx, ownerId);
      if (deal === 'held') {
        await acceptOffer(tx, { jobs, payments }, seller, offerId, null);
        return;
      }
      const other = { amountCents: partOf(priceCents, COUNTEROFFER) };
      await counterOffer(tx, payments, seller, offerId, other, null);
      await writeOnce(tx, scene, one, messageToBuyer(other.amountCents));
    });
  }
}

/** The ones first for which they have made no offer yet, and then those for which it is longest ago. */
async function inTurn(db: Reader, all: readonly Offered[], buyerId: string): Promise<Offered[]> {
  const itemIds = all.map(({ itemId }) => itemId);
  const found = await db
    .select({ itemId: offers.itemId, last: sql<string>`max(${offers.createdAt})::text` })
    .from(offers)
    .where(and(eq(offers.buyerId, buyerId), inArray(offers.itemId, itemIds)))
    .groupBy(offers.itemId);
  const lastOf = new Map(found.map(({ itemId, last }) => [itemId, last]));
  return all.toSorted((a, b) => {
    const [first, second] = [lastOf.get(a.itemId) ?? '', lastOf.get(b.itemId) ?? ''];
    return first === second ? 0 : first < second ? -1 : 1;
  });
}

/** With their first counteroffer a neighbor writes a few words. Never again: the buyer has read them, or will. */
async function writeOnce(
  tx: Transaction,
  { neighbors, buyerId }: Scene,
  { itemId, sellerId, ownerId }: Offered,
  body: string,
): Promise<void> {
  const isOfBuyer = eq(threads.buyerId, buyerId);
  const senders = neighbors.map((one) => one.ownerId);
  if (await hasWritten(tx, and(isOfBuyer, inArray(messages.senderId, senders)))) return;
  const isThis = and(isOfBuyer, eq(threads.itemId, itemId));
  const [thread] = await tx.select({ id: threads.id }).from(threads).where(isThis);
  if (thread === undefined) throw new Error('The offer has no conversation');
  await writeMessage(tx, { ...thread, buyerId, sellerId }, ownerId, { body });
}

async function hasWritten(db: Reader, which: ReturnType<typeof and>): Promise<boolean> {
  const found = await db
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .where(which)
    .limit(1);
  return found.length > 0;
}

// What people of the crowd do with a test shop.

/** So many offers wait for the test seller. */
const OFFERS = [90, 80] as const;
/** For less nobody makes an offer. */
const CHEAPEST_CENTS = 500;

/** Two offers of two people, for the dearest cards that had none yet. */
export async function addOffersFor({ pool, sellerId }: Scene): Promise<void> {
  const db = createDatabase(pool);
  const isOfCrowd = and(eq(offers.sellerId, sellerId), inArray(offers.buyerId, crowdIds));
  const countOpen = (from: Reader) => from.$count(offers, and(isOfCrowd, isOpen));
  if ((await countOpen(db)) > 0) return;
  let turn = await db.$count(offers, isOfCrowd);
  for (const [known, percent] of OFFERS.entries()) {
    const last = sql`(select max(o.created_at) from app.offers o where o.item_id = ${items.id}
      and o.buyer_id = any(${sql.param(crowdIds)}::uuid[]))`;
    const all = await db
      .select({ id: items.id, priceCents: items.priceCents })
      .from(items)
      .where(and(isPublicOf(sellerId), gte(items.priceCents, CHEAPEST_CENTS)))
      .orderBy(sql`${last} nulls first`, desc(items.priceCents), asc(items.id))
      .limit(10);
    await takeFirst(pool, all, async (tx, { id, priceCents }) => {
      await lockExamples(tx, `offers for ${sellerId}`);
      if ((await countOpen(tx)) !== known) return; // another phone has begun at the same moment
      const buyer = await load(tx, crowdIds[turn++ % crowdIds.length] ?? '');
      const amountCents = partOf(priceCents ?? 0, percent);
      await createOffer(tx, buyer, id, { channel: 'booth', amountCents }, null);
    });
  }
}

/** What everybody can have now at the booth of this shop. */
const isPublicOf = (sellerId: string) =>
  and(
    eq(items.sellerId, sellerId),
    inArray(items.visibility, ['live', 'next_show']),
    eq(saleStateNow, 'available'),
  );

/** One question, about a card without a price when there is one. */
export async function addQuestionFor({ pool, sellerId }: Scene): Promise<void> {
  const db = createDatabase(pool);
  const isAsked = and(eq(threads.sellerId, sellerId), inArray(messages.senderId, crowdIds));
  if (await hasWritten(db, isAsked)) return;
  const all = await db
    .select({ id: items.id })
    .from(items)
    .where(isPublicOf(sellerId))
    .orderBy(sql`${items.priceCents} desc nulls first`, asc(items.id))
    .limit(10);
  await takeFirst(pool, all, async (tx, { id }) => {
    await lockExamples(tx, `offers for ${sellerId}`);
    if (await hasWritten(tx, isAsked)) return;
    const buyer = await load(tx, crowdIds.at(-1) ?? '');
    await writeAboutItem(tx, buyer, id, { body: MESSAGE_TO_SELLER });
  });
}

/** Some of the crowd watch the dearest card of a test shop. */
export async function addWatchersFor(scene: Scene): Promise<void> {
  const { pool, sellerId } = scene;
  const db = createDatabase(pool);
  if (!(await isCounted(scene, businessConfig.watchers.since))) return;
  const isWatched = and(eq(follows.itemSellerId, sellerId), isHeartOfCrowd());
  if ((await db.$count(follows, isWatched)) > 0) return;
  const all = await db
    .select({ id: items.id })
    .from(items)
    .where(and(isPublicOf(sellerId), isNotNull(items.priceCents)))
    .orderBy(desc(items.priceCents), asc(items.id))
    .limit(1);
  await takeFirst(pool, all, async (tx, { id }) => {
    await lockExamples(tx, `offers for ${sellerId}`);
    if ((await tx.$count(follows, isWatched)) === 0) await addHearts(tx, id, WATCH_OWN);
  });
}
