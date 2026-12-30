import { businessConfig } from '@app/config';
import {
  cards,
  type Database,
  items,
  mayHearOf,
  offeredItems,
  publicBooths,
  type Transaction,
  USER_LOCK,
  users,
  wantItems,
  wantMatches,
} from '@app/db';
import {
  type CardIdentity,
  cleanGrade,
  compareTables,
  type Grader,
  isSamePlayer,
  type WantCopy,
} from '@app/domain';
import {
  and,
  type Column,
  desc,
  eq,
  inArray,
  isNull,
  not,
  or,
  type SQL,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';

import {
  againIfJoined,
  type CardInput,
  cleanCard,
  isCard,
  lockCatalog,
  nameCard,
  playerProblems,
} from './catalog.ts';
import type { ViewDependencies } from './deal-views.ts';
import { badField, badQuery, HttpError, type Problem } from './errors.ts';
import { isForNextShow, listing, loadTiles } from './listings.ts';
import { identityOf } from './moving-wants.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { refuse } from './products.ts';
import { findPublicCard, isPublic } from './public-cards.ts';
import { loadShow } from './shows.ts';

type Reader = Pick<Database, 'select' | '$count'>;

export const noSuchWant = () =>
  new HttpError(404, 'not_found', 'There is no such card on your list');

export interface WantInput {
  /** One of the two. */
  cardId?: string | undefined;
  card?: CardInput | undefined;
  copy: WantCopy;
  grader?: Grader | undefined;
  /** As on the label. */
  grade?: string | undefined;
  /** null = any price. */
  maxPriceCents: number | null;
}

/**
 * Puts a card on the list of someone. When its number is there already, that entry only gets the new price. If it was
 * for another player it becomes this card, because one of the two was a mistake.
 *
 * With `keepKnown` that entry stays as it is, for whoever adds something that the person has not asked for.
 *
 * Call rememberMatches() in another transaction after this one: a card that is published at this moment is then either
 * found by it, or told by the job.
 */
export async function addWant(
  tx: Transaction,
  userId: string,
  { cardId, card, copy, maxPriceCents, ...slab }: WantInput,
  { keepKnown = false } = {},
): Promise<{ wantId: string; isNew: boolean }> {
  const { grader, grade } = readSlab(copy, slab);
  // One after the other, so that the same request at the same moment finds this one, and the limit holds.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(USER_LOCK);
  const wanted = await readCard(tx, { cardId, card });
  const isTheirs = eq(wantItems.userId, userId);
  const [known] = await tx
    .select()
    .from(wantItems)
    .where(
      and(
        isTheirs,
        eq(wantItems.productKey, wanted.productKey),
        eq(wantItems.copy, copy),
        sql`(${wantItems.grader}, ${wantItems.grade}) is not distinct from (${grader}, ${grade})`,
      ),
    )
    .for('update');
  if (known !== undefined) {
    const isRight = isSamePlayer(known.card, wanted.card);
    if (!keepKnown && (!isRight || known.maxPriceCents !== maxPriceCents)) {
      const card = isRight ? known.card : wanted.card;
      await tx.update(wantItems).set({ card, maxPriceCents }).where(eq(wantItems.id, known.id));
    }
    return { wantId: known.id, isNew: false };
  }
  if ((await tx.$count(wantItems, isTheirs)) >= businessConfig.wants.perPerson) {
    throw new HttpError(409, 'too_many_wants', 'Your want list is full');
  }
  const [added] = await tx
    .insert(wantItems)
    .values({ userId, ...wanted, copy, grader, grade, maxPriceCents })
    .returning({ id: wantItems.id });
  if (added === undefined) throw new Error('The want was not saved');
  return { wantId: added.id, isNew: true };
}

/**
 * As the catalog has the card, or as it was typed. The card is held until the want is saved: an admin who gives it
 * another name or key can take its wants along, so they must see this one, or be done before. "for key share" is not
 * enough: a checklist can take the number of the card meanwhile.
 */
async function readCard(
  tx: Transaction,
  { cardId, card }: Pick<WantInput, 'cardId' | 'card'>,
): Promise<{ productKey: string; card: CardIdentity }> {
  const hold = (where: SQL | undefined) =>
    againIfJoined(async () => {
      const [found] = await tx.select().from(cards).where(where).for('share');
      return found;
    });
  if (card === undefined) {
    const known = cardId === undefined ? undefined : await hold(and(isCard(cardId), isPublic(tx)));
    if (known === undefined) throw new HttpError(404, 'not_found', 'There is no such card');
    return { productKey: known.identityKey, card: identityOf(known) };
  }
  const problems: Problem[] = [];
  const typed = cleanCard(card, '/card', problems);
  refuse(problems);
  const { identityKey: key } = typed;
  const isJoined = sql`${cards.id} = (select into_card_id from app.card_joins where identity_key = ${key})`;
  const isNamed = or(eq(cards.identityKey, key), isJoined);
  // A card can be getting this name at the moment, and bring a want of the same person. Whoever does that holds this.
  await lockCatalog(tx);
  const known = await hold(and(isNull(cards.sellerId), isNamed));
  // Only the public catalog is asked about another player. What nobody can see at the moment is held all the same.
  const isShown = known !== undefined && (await findPublicCard(tx, known.id)) !== undefined;
  const others = isShown ? playerProblems(typed, known) : [];
  if (others.length > 0) {
    const message = 'The catalog has another player under this number. Use the id in details';
    throw new HttpError(409, 'other_player', message, others);
  }
  const wanted = known === undefined || known.identityKey === key ? typed : known;
  return { productKey: wanted.identityKey, card: identityOf(wanted) };
}

/** Refuses what the database would refuse too, because Postgres then writes the row into its log. */
function readSlab(copy: WantCopy, { grader, grade }: Pick<WantInput, 'grader' | 'grade'>) {
  if (copy !== 'slab' && grader !== undefined) throw badField('/grader', 'only_for_a_slab');
  if (grade === undefined) return { grader: grader ?? null, grade: null };
  if (grader === undefined) throw badField('/grader', 'required');
  const clean = cleanGrade(grader, grade);
  if (clean === undefined) throw badField('/grade', 'not_a_grade');
  return { grader, grade: clean };
}

const isWantOf = (userId: string, wantId: string) =>
  and(eq(wantItems.id, wantId), eq(wantItems.userId, userId));

/** The same for one of someone else and one that does not exist. */
export async function changeWant(
  db: Pick<Database, 'update'>,
  userId: string,
  wantId: string,
  maxPriceCents: number | null,
): Promise<void> {
  const changed = await db
    .update(wantItems)
    .set({ maxPriceCents })
    .where(isWantOf(userId, wantId))
    .returning({ id: wantItems.id });
  if (changed.length === 0) throw noSuchWant();
}

export async function removeWant(
  db: Pick<Database, 'delete'>,
  userId: string,
  wantId: string,
): Promise<void> {
  const removed = await db
    .delete(wantItems)
    .where(isWantOf(userId, wantId))
    .returning({ id: wantItems.id });
  if (removed.length === 0) throw noSuchWant();
}

/** Wants with the card that the public catalog has for them, the newest first. */
async function readWants(db: Reader, where: SQL | undefined, limit?: number) {
  const query = db
    .select({
      want: wantItems,
      known: { id: cards.id, player: cards.player, isRookie: cards.isRookie },
      microseconds: microsecondsOf(wantItems.createdAt),
    })
    .from(wantItems)
    .leftJoin(cards, and(eq(cards.identityKey, wantItems.productKey), isPublic(db)))
    .where(where)
    .orderBy(desc(wantItems.createdAt), desc(wantItems.id));
  const rows = await (limit === undefined ? query : query.limit(limit));
  return rows.map(({ want, known, microseconds }) => {
    // A number with a mistake is the card of somebody else.
    const card = known !== null && isSamePlayer(known, want.card) ? known : null;
    return { ...want, cardId: card?.id ?? null, isRookie: card?.isRookie ?? null, microseconds };
  });
}
type WantRow = Awaited<ReturnType<typeof readWants>>[number];

/** Adds what is offered at this moment. */
async function viewWants(db: Reader, rows: readonly WantRow[]) {
  const wantIds = rows.filter((want) => want.cardId !== null).map((want) => want.id);
  const offered = offeredItems(db, inArray(wantItems.id, wantIds));
  const counts = await db
    .select({
      wantId: offered.wantId,
      count: sql<number>`count(*)::int`,
      lowestPriceCents: sql<number | null>`min(${offered.priceCents})`,
    })
    .from(offered)
    .groupBy(offered.wantId);
  return rows.map(({ id, card, cardId, ...want }) => {
    const { count = 0, lowestPriceCents = null } = counts.find((one) => one.wantId === id) ?? {};
    return {
      id,
      title: nameCard({ ...card, isRookie: want.isRookie }, want),
      card,
      cardId,
      copy: want.copy,
      grader: want.grader,
      grade: want.grade,
      maxPriceCents: want.maxPriceCents,
      currency: want.currency,
      offered: { count, lowestPriceCents },
      createdAt: want.createdAt,
    };
  });
}

export async function findWant(db: Reader, userId: string, wantId: string) {
  const [want] = await viewWants(db, await readWants(db, isWantOf(userId, wantId)));
  return want;
}

export async function listWants(db: Reader, userId: string, { after, limit }: Page) {
  const isTheirs = eq(wantItems.userId, userId);
  const where = and(isTheirs, comesAfter(wantItems.createdAt, wantItems.id, after));
  const { rows, next } = cutPage(await readWants(db, where, limit + 1), limit, (want) => want);
  return {
    wants: await viewWants(db, rows),
    next,
    count: await db.$count(wantItems, isTheirs),
    limit: businessConfig.wants.perPerson,
  };
}

export interface MatchFilter extends Page {
  /** Only what fits this one. */
  wantId?: string | undefined;
  /** Only what is at this show, in the order of the tables and without a next page. */
  showId?: string | undefined;
}

/**
 * What is for sale now of what someone looks for, the newest first. Always looked up: want_matches only says since
 * when they can know.
 */
export async function listMatches(
  view: ViewDependencies & { db: Reader },
  userId: string,
  { wantId, showId, after, limit }: MatchFilter,
) {
  const { db } = view;
  const isTheirs = wantId === undefined ? eq(wantItems.userId, userId) : isWantOf(userId, wantId);
  if (wantId !== undefined && (await db.$count(wantItems, isTheirs)) === 0) throw noSuchWant();
  const { rows, next } =
    showId === undefined
      ? await findNewest(db, isTheirs, { after, limit })
      : {
          rows: await findWantedAt(db, isTheirs, await loadTables(db, userId, showId)),
          next: null,
        };
  const tiles = await loadTiles(
    view,
    rows.map(({ id }) => id),
  );
  return {
    matches: tiles.flatMap((found) => {
      const match = rows.find(({ id }) => id === found.id);
      return match === undefined
        ? []
        : { wantIds: match.wantIds, since: match.since, listing: found };
    }),
    next,
  };
}

type Offered = ReturnType<typeof offeredItems>;

/** One row for each item, that can fit several wants. */
function columnsOf({ wantId, itemId, since: couldKnow }: Offered) {
  const since = sql`max(coalesce(${wantMatches.createdAt}, ${couldKnow}))`;
  return {
    id: itemId,
    wantIds: sql<string[]>`array_agg(${wantId} order by ${wantId})`,
    since: sql<Date>`${since}`.mapWith(wantMatches.createdAt),
    microseconds: sql<string>`(extract(epoch from ${since}) * 1000000)::bigint::text`,
  };
}
const isTold = ({ wantId, itemId }: Offered) =>
  and(eq(wantMatches.wantId, wantId), eq(wantMatches.itemId, itemId));

async function findNewest(db: Reader, which: SQL | undefined, { after, limit }: Page) {
  const wants = (await readWants(db, which)).filter((want) => want.cardId !== null);
  const wantIds = wants.map((want) => want.id);
  const offered = offeredItems(db, inArray(wantItems.id, wantIds));
  const columns = columnsOf(offered);
  const { since, id } = columns;
  const found = await db
    .select(columns)
    .from(offered)
    .leftJoin(wantMatches, isTold(offered))
    .groupBy(id)
    .having(after === undefined ? undefined : sql`(${since}, ${id}) < ${readCursor(after)}`)
    .orderBy(desc(since), desc(id))
    .limit(limit + 1);
  return cutPage(found, limit, (match) => match);
}

const CURSOR = /^(\d{1,16})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** As comesAfter() reads it, for a time that is in no column. */
function readCursor(cursor: string): SQL {
  const [, microseconds, id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (microseconds === undefined || id === undefined) throw badQuery('/after', 'not_a_cursor');
  return sql`(timestamptz 'epoch' + ${microseconds}::bigint * interval '1 microsecond', ${id}::uuid)`;
}

/** The booths of a show for one person: only those of sellers of whom they may hear. */
export interface Tables {
  /** Whether this is one of the sellers. */
  isOfOne: (sellerId: SQLWrapper) => SQL;
  /** For a query with a listing: whether it is at one of these. */
  isThere: SQL | undefined;
  /** The order of a walk from table to table, and all items of one seller together. */
  placeOf: (sellerId: SQLWrapper) => SQL<number>;
}

export async function loadTables(db: Reader, userId: string, showId: string): Promise<Tables> {
  await loadShow(db, showId); // 404 for a show that does not exist
  // The booths in a query of their own. Postgres has not counted those of a new show yet, takes them for one and
  // then goes through all of them again for each item that fits. That took longer than a request may.
  const { sellerId, isNext, tableNumber } = publicBooths;
  const found = await db
    .select({ sellerId, isNext, tableNumber })
    .from(publicBooths)
    .innerJoin(users, eq(users.id, userId))
    .where(and(eq(publicBooths.showId, showId), mayHearOf(users.id, sellerId)));
  const tables = found.toSorted(
    (a, b) => compareTables(a.tableNumber, b.tableNumber) || (a.sellerId < b.sellerId ? -1 : 1),
  );
  const idsOf = (some: typeof tables) => sql.param(some.map((table) => table.sellerId));
  const isOf = (some: typeof tables) => (id: SQLWrapper) =>
    sql`${id} = any(${idsOf(some)}::uuid[])`;
  const isNextOne = isOf(tables.filter((table) => table.isNext));
  return {
    isOfOne: isOf(tables),
    // The rule of isAtBooth.
    isThere: and(
      isOf(tables)(listing.sellerId),
      or(isNextOne(listing.sellerId), not(isForNextShow)),
    ),
    placeOf: (id) => sql<number>`array_position(${idsOf(tables)}::uuid[], ${id})`,
  };
}

/** The first ones of a walk. The items of one seller stand together, by their id. */
export const walkAlong = <T extends { id: string; place: number }>(found: readonly T[]): T[] =>
  found
    .toSorted((a, b) => a.place - b.place || (a.id < b.id ? -1 : 1))
    .slice(0, businessConfig.shows.cardsToWalkTo);

/** What fits the wants of somebody there, by booth, with the most that they would pay for it. */
export async function findWantedAt(
  db: Reader,
  which: SQL | undefined,
  { isOfOne, isThere, placeOf }: Tables,
) {
  // First what is there of these cards, step by step and as lists. As joins Postgres goes through the whole catalog and all
  // that these sellers have, because it does not know that somebody has 500 wants and a card has a hundred copies.
  const isIn = (column: Column, list: SQLWrapper) => sql`${column} = any(array(${list}))`;
  const keys = db.select({ key: wantItems.productKey }).from(wantItems).where(which);
  const cardIds = db
    .select({ id: cards.id })
    .from(cards)
    .where(and(isIn(cards.identityKey, keys), isNull(cards.sellerId)));
  const copies = await db
    .select({ id: items.id })
    .from(items)
    .innerJoin(listing, eq(listing.itemId, items.id))
    .where(and(isIn(items.cardId, cardIds), isOfOne(items.sellerId), isThere));
  // As values, and on this column: then it is quick from whichever end Postgres begins. For somebody whose wants it has not
  // counted yet, it begins with those, and looked through the whole list for each copy.
  const itemIds = sql.param(copies.map(({ id }) => id));
  const isThis = and(which, sql`${items.id} = any(${itemIds}::uuid[])`);
  const offered = offeredItems(db, isThis, sql`true`); // the booths are only of sellers of whom they may hear
  const rows = await db
    .select({
      id: offered.itemId,
      place: placeOf(offered.sellerId),
      wantId: offered.wantId,
      wantedPlayer: offered.wantedPlayer,
      player: offered.player,
      maxPriceCents: offered.maxPriceCents,
      since: sql<Date>`coalesce(${wantMatches.createdAt}, ${offered.since})`.mapWith(
        wantMatches.createdAt,
      ),
    })
    .from(offered)
    .leftJoin(wantMatches, isTold(offered));
  // A number with a mistake is the card of somebody else.
  const right = rows.filter(
    (row) => row.player === row.wantedPlayer || isSamePlayer(row, { player: row.wantedPlayer }),
  );
  const found = [...Map.groupBy(right, ({ id }) => id)].flatMap(([id, fits]) => {
    const [first] = fits;
    if (first === undefined) return [];
    const most = Math.max(...fits.map((fit) => fit.maxPriceCents ?? Infinity));
    return {
      id,
      place: first.place,
      wantIds: fits.map((fit) => fit.wantId).toSorted(),
      since: new Date(Math.max(...fits.map((fit) => fit.since.getTime()))),
      maxPriceCents: most === Infinity ? null : most,
    };
  });
  return walkAlong(found);
}
