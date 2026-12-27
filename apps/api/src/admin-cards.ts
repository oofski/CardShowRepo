import { isDeepStrictEqual } from 'node:util';

import {
  bids,
  cardJoins,
  cards,
  closeBidsFor,
  type Database,
  items,
  type JobSender,
  lockItems,
  type Transaction,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import { type CardIdentity, cardIdentityKey, isSamePlayer } from '@app/domain';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { Pool } from 'pg';
import { z } from 'zod';

import { conflict } from './aftercare.ts';
import {
  type CardInput,
  cleanCard,
  describeCard,
  FROM_SELLER,
  isSameText,
  lockCatalog,
} from './catalog.ts';
import { closeMistakenOffers, describeItems } from './deals.ts';
import { badField, HttpError, type Problem } from './errors.ts';
import { cardSchema, idSchema, publicSellerSchema } from './fields.ts';
import { identityOf, leaveWants, moveWants } from './moving-wants.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { refuse } from './products.ts';
import { hasCardWords } from './public-cards.ts';

type Reader = Pick<Database, 'select'>;
type CardRow = typeof cards.$inferSelect;

/** Of a card that an admin has checked, one by one. */
const FROM_ADMIN = 'admin';

const countsSchema = {
  items: z.int().describe('Of all sellers, private ones too'),
  published: z.int(),
};
export const listedCardSchema = z
  .object({
    card: cardSchema,
    typedBy: publicSellerSchema.nullable().describe('null = it comes from a list'),
    ...countsSchema,
  })
  .meta({ id: 'AdminListedCard' });
export const adminCardSchema = z
  .object({
    card: cardSchema,
    ...countsSchema,
    similar: z
      .array(cardSchema)
      .describe('Of the same sport and year with the same number, or the same player without one'),
    joined: z
      .array(z.object({ id: idSchema, at: z.date() }))
      .describe(
        'Cards that were joined to this one. Their ids still find it. So do their names for a new item or want, ' +
          'until an admin says that there is a card with the old name too, but never in a search',
      ),
  })
  .meta({ id: 'AdminCard' });

/** Only the catalog for everyone: nobody learns what a seller has typed in and never published (D14). */
const isShared = isNull(cards.sellerId);
const noSuchCard = () => new HttpError(404, 'not_found', 'There is no such card');
const counts = {
  items: sql<number>`(select count(*)::int from app.items i where i.card_id = cards.id)`,
  published: sql<number>`(select count(*)::int from app.items i where i.card_id = cards.id
    and app.is_listed(i.visibility, i.sale_state))`,
};

export const CARD_STATES = ['typed', 'all'] as const;

/** Cards, the newest first. typed: what a seller typed in and nobody has checked. */
export async function listAdminCards(
  db: Reader,
  {
    state,
    q,
    after,
    limit,
  }: Page & { state: (typeof CARD_STATES)[number]; q?: string | undefined },
) {
  const found = await db
    .select({
      card: cards,
      typedBy: { handle: users.handle, displayName: users.displayName },
      ...counts,
      microseconds: microsecondsOf(cards.createdAt),
    })
    .from(cards)
    .leftJoin(users, and(eq(users.id, cards.createdBy), eq(cards.source, FROM_SELLER)))
    .where(
      and(
        isShared,
        state === 'typed' ? eq(cards.source, FROM_SELLER) : undefined,
        q === undefined ? undefined : hasCardWords(q),
        comesAfter(cards.createdAt, cards.id, after),
      ),
    )
    .orderBy(desc(cards.createdAt), desc(cards.id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, ({ card, microseconds }) => ({
    id: card.id,
    microseconds,
  }));
  return { cards: rows, next };
}

const SIMILAR = 50;

export async function loadAdminCard(
  db: Reader,
  cardId: string,
): Promise<z.input<typeof adminCardSchema>> {
  const [found] = await db
    .select({ card: cards, ...counts })
    .from(cards)
    .where(and(eq(cards.id, cardId), isShared));
  if (found === undefined) throw noSuchCard();
  const { sport, year, cardNumber, player } = found.card;
  const similar = await db
    .select()
    .from(cards)
    .where(
      and(
        isShared,
        ne(cards.id, cardId),
        eq(cards.sport, sport),
        sql`left(${cards.year}, 4) = ${year.slice(0, 4)}`,
        sql`lower(${cards.cardNumber}) = lower(${cardNumber})`,
        cardNumber === '' ? sql`lower(${cards.player}) = lower(${player})` : undefined,
      ),
    )
    .orderBy(asc(cards.brand), asc(cards.setName), asc(cards.id))
    .limit(SIMILAR);
  const joined = await db
    .select({ id: cardJoins.id, at: cardJoins.createdAt })
    .from(cardJoins)
    .where(eq(cardJoins.intoCardId, cardId))
    .orderBy(asc(cardJoins.createdAt));
  return { ...found, similar, joined };
}

/** Someone has added an item with this card while we waited for the lock of the card. */
class ItemAddedError extends Error {}
const TRIES = 3;

/**
 * Changes a card with all its items held, because offers for them can close. Whoever has an item takes its card
 * afterwards, so the items come first. In between a new one can slip in: then it starts again.
 *
 * @param cardIds the card itself, and others that are changed or only have to stay.
 */
async function withCard(
  pool: Pool,
  cardIds: readonly [string, ...string[]],
  change: (tx: Transaction, held: { rows: CardRow[]; itemIds: string[] }) => Promise<void>,
): Promise<void> {
  for (let tries = 0; tries < TRIES; tries += 1) {
    try {
      return await withTransaction(pool, async (tx) => {
        const isOfCard = eq(items.cardId, cardIds[0]);
        const itemIds = (await lockItems(tx, isOfCard)).map(({ id }) => id);
        await lockCatalog(tx);
        const rows = await tx
          .select()
          .from(cards)
          .where(and(inArray(cards.id, [...cardIds]), isShared))
          .orderBy(asc(cards.identityKey))
          .for('update');
        if (rows.length < cardIds.length) throw noSuchCard();
        if ((await tx.$count(items, and(isOfCard, notInArray(items.id, itemIds)))) > 0) {
          throw new ItemAddedError();
        }
        await change(tx, { rows, itemIds });
      });
    } catch (error) {
      if (!(error instanceof ItemAddedError)) throw error;
    }
  }
  throw conflict('busy', 'People are adding this card at the moment. Try again');
}

const sameCard = (cardId: string) =>
  conflict('same_card', 'Another card is the same as this one. Join them', [
    { path: '/cardId', issue: cardId },
  ]);

/**
 * Corrects a card, or says that it is right as it is. From then on it counts as checked.
 *
 * When it becomes another card, only the admin knows whether there is a card with the old name too, such as the base
 * card of a parallel. When there is none the name was a mistake, and whoever looks for it means this card.
 */
export async function correctAdminCard(
  pool: Pool,
  jobs: JobSender,
  adminId: string,
  cardId: string,
  { oldNameExists, ...input }: CardInput & { oldNameExists?: boolean | undefined },
): Promise<void> {
  const problems: Problem[] = [];
  const card = cleanCard(input, '', problems);
  refuse(problems);
  await withCard(pool, [cardId], async (tx, { rows: [present], itemIds }) => {
    if (present === undefined) throw noSuchCard();
    // Not by the key that it has: a list can have taken its number, and that is still the same.
    const isRenamed = cardIdentityKey(present) !== card.identityKey;
    if (isRenamed && oldNameExists === undefined) throw badField('/oldNameExists', 'required');
    const isOldNameFree = isRenamed && oldNameExists === true;
    // A list can have taken the number for another player. Then this one stands next to it (see importCards).
    const asideKey = `${card.identityKey}|${cardId}`;
    const isAside =
      present.identityKey === asideKey &&
      isSamePlayer(present, card) &&
      (await isKeyTaken(tx, cardId, card));
    const identityKey = isAside ? asideKey : card.identityKey;
    const freedNamesOf = await freeKey(tx, cardId, identityKey);
    if (isOldNameFree) freedNamesOf.push(...(await freeNames(tx, isNameOf(present))));

    const before = await describeItems(tx, itemIds);
    const source = present.source === FROM_SELLER ? FROM_ADMIN : present.source;
    const { makerCode = null, isAutograph = null, isRookie = null } = card;
    const values = { ...card, identityKey, makerCode, isAutograph, isRookie, source };
    if (isDeepStrictEqual(factsOf(values), factsOf(present))) return;
    await tx.update(cards).set(values).where(eq(cards.id, cardId));
    await writeAudit(tx, {
      actorId: adminId,
      action: 'card.corrected',
      entity: 'card',
      entityId: cardId,
      before: factsOf(present),
      after: { ...factsOf(values), oldNameExists, freedNamesOf },
    });
    if (
      present.sport !== values.sport ||
      !isSameText(describeCard(present), describeCard(values))
    ) {
      await closeBidsFor(tx, adminId, { cardId });
    }
    const found = isOldNameFree ? await leaveWants(tx, present) : [];
    if (!isOldNameFree) await moveWants(tx, present, values);
    await closeMistakenOffers(tx, adminId, before);
    await tellWantLists(tx, jobs, inArray(items.cardId, [cardId, ...found]));
  });
}

/** What a card is, for the history. */
function factsOf(card: Pick<CardRow, Fact>) {
  const { makerCode, isAutograph, isRookie, source, identityKey } = card;
  return { ...identityOf(card), makerCode, isAutograph, isRookie, source, identityKey };
}
type Fact =
  | keyof CardIdentity
  | 'makerCode'
  | 'isAutograph'
  | 'isRookie'
  | 'source'
  | 'identityKey';

/**
 * The caller holds the catalog, so nobody else takes the key meanwhile.
 *
 * @returns the same as freeNames().
 */
async function freeKey(tx: Transaction, cardId: string, identityKey: string): Promise<string[]> {
  const isKey = and(eq(cards.identityKey, identityKey), isShared, ne(cards.id, cardId));
  const [other] = await tx.select({ id: cards.id }).from(cards).where(isKey);
  if (other !== undefined) throw sameCard(other.id);
  const isJoin = eq(cardJoins.identityKey, identityKey);
  const [join] = await tx.select().from(cardJoins).where(isJoin);
  if (join === undefined) return [];
  if (join.intoCardId !== cardId) throw sameCard(join.intoCardId);
  return freeNames(tx, isJoin); // the card gets the name that was joined to it
}

/**
 * The joins that stand for the name of this card: of the cards that were joined to it, and of its number. A list can have
 * taken that, and the card of the list was joined to another one since.
 */
const isNameOf = (card: CardRow) =>
  or(eq(cardJoins.intoCardId, card.id), eq(cardJoins.identityKey, cardIdentityKey(card)));

/**
 * The old links still need these rows, but whoever types one of the names gets a card of their own from then on.
 *
 * @returns the cards that had them. A person needs that to undo it.
 */
async function freeNames(tx: Transaction, which: SQL | undefined): Promise<string[]> {
  const end = sql`'|' || ${cardJoins.id}`;
  const freed = await tx
    .update(cardJoins)
    .set({ identityKey: sql`${cardJoins.identityKey} || ${end}` })
    .where(and(which, sql`${cardJoins.identityKey} not like '%' || ${end}`))
    .returning({ id: cardJoins.id });
  return freed.map(({ id }) => id);
}

/** By another card of the catalog, or by a name that leads to one. Not by the same card: the two have to be joined. */
async function isKeyTaken(
  tx: Transaction,
  cardId: string,
  card: Pick<CardRow, 'identityKey' | 'player'>,
): Promise<boolean> {
  const leadsTo = sql`${cards.id} in (select into_card_id from app.card_joins where identity_key = ${card.identityKey})`;
  const isIt = or(eq(cards.identityKey, card.identityKey), leadsTo);
  const others = await tx
    .select()
    .from(cards)
    .where(and(isIt, isShared, ne(cards.id, cardId)));
  return others.some((other) => !isSamePlayer(other, card));
}

/** @returns whether the first card is gone already because it was joined to the other one. */
async function isJoined(db: Reader, cardId: string, intoCardId: string): Promise<boolean> {
  const isThis = and(eq(cardJoins.id, cardId), eq(cardJoins.intoCardId, intoCardId));
  const found = await db.select({ id: cardJoins.id }).from(cardJoins).where(isThis);
  return found.length > 0;
}

/**
 * Joins a card to another one that is the same. Its items and bids go over, and whoever has its old link gets the other
 * card. So does whoever looks for the old name or types it, but only when no other card has that name too. With one number
 * (a list has taken that of the other one, see importCards) no answer changes that: it is one card.
 */
export async function joinCards(
  pool: Pool,
  db: Reader,
  jobs: JobSender,
  adminId: string,
  cardId: string,
  { intoCardId, oldNameExists }: { intoCardId: string; oldNameExists: boolean },
): Promise<void> {
  if (cardId === intoCardId) throw conflict('same_card', 'This is the same card already');
  if (await isJoined(db, cardId, intoCardId)) return;
  await withCard(pool, [cardId, intoCardId], async (tx, { rows, itemIds }) => {
    const old = rows.find(({ id }) => id === cardId);
    const into = rows.find(({ id }) => id === intoCardId);
    if (old === undefined || into === undefined) throw noSuchCard();
    const isOldNameFree = oldNameExists && cardIdentityKey(old) !== cardIdentityKey(into);
    const before = await describeItems(tx, itemIds);
    await tx
      .update(items)
      .set({ cardId: intoCardId, version: sql`${items.version} + 1` })
      .where(eq(items.cardId, cardId));
    await moveBids(tx, adminId, cardId, intoCardId);
    const found = isOldNameFree ? await leaveWants(tx, old) : [];
    const hasMoved = !isOldNameFree && (await moveWants(tx, old, into));
    await closeMistakenOffers(tx, adminId, before);

    if (into.source === FROM_SELLER) {
      // Or it would be forgotten as soon as no item uses it.
      await tx.update(cards).set({ source: FROM_ADMIN }).where(eq(cards.id, intoCardId));
    }
    const { identityKey } = old;
    await tx.insert(cardJoins).values({ id: cardId, intoCardId, identityKey, madeBy: adminId });
    const freedNamesOf = isOldNameFree ? await freeNames(tx, isNameOf(old)) : [];
    // Cards that were joined to this one before.
    await tx.update(cardJoins).set({ intoCardId }).where(eq(cardJoins.intoCardId, cardId));
    await tx.delete(cards).where(eq(cards.id, cardId));
    const { searchWords, extraWords, createdBy } = old;
    await writeAudit(tx, {
      actorId: adminId,
      action: 'card.joined',
      entity: 'card',
      entityId: cardId,
      // All that a person needs to undo it (docs/RUNBOOK.md).
      before: { ...factsOf(old), searchWords, extraWords, createdBy, itemIds },
      after: { intoCardId, oldNameExists, freedNamesOf },
    });
    // Whoever looked for the old card has not heard of the items that the other one had.
    const isNews = hasMoved ? eq(items.cardId, intoCardId) : inArray(items.id, itemIds);
    await tellWantLists(tx, jobs, or(isNews, inArray(items.cardId, found)));
  });
}

/** Nobody is bound to a card with another name, so the open ones end. The others keep their history. */
async function moveBids(
  tx: Transaction,
  adminId: string,
  cardId: string,
  intoCardId: string,
): Promise<void> {
  const isOfOld = eq(bids.cardId, cardId);
  await tx.select({ id: bids.id }).from(bids).where(isOfOld).orderBy(asc(bids.id)).for('update');
  await closeBidsFor(tx, adminId, { cardId });
  await tx.update(bids).set({ cardId: intoCardId }).where(isOfOld);
}

/** These items are what somebody else looks for by now. */
async function tellWantLists(
  tx: Transaction,
  jobs: JobSender,
  which: SQL | undefined,
): Promise<void> {
  const listed = await tx
    .select({ id: items.id })
    .from(items)
    .where(and(which, ne(items.visibility, 'private')));
  if (listed.length === 0) return;
  await jobs.send(tx, 'listings.changed', { itemIds: listed.map(({ id }) => id) });
}
