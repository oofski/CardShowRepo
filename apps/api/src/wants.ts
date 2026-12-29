import { businessConfig } from '@app/config';
import {
  cards,
  type Database,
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
import { and, desc, eq, inArray, isNull, not, or, type SQL, sql } from 'drizzle-orm';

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
 * Call rememberMatches() in another transaction after this one: a card that is published at this moment is then either
 * found by it, or told by the job.
 */
export async function addWant(
  tx: Transaction,
  userId: string,
  { cardId, card, copy, maxPriceCents, ...slab }: WantInput,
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
    if (!isRight || known.maxPriceCents !== maxPriceCents) {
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

/** At a show nobody walks to more tables than this. */
const MOST_AT_A_SHOW = 200;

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
  const wants = await readWants(
    db,
    wantId === undefined ? eq(wantItems.userId, userId) : isWantOf(userId, wantId),
  );
  if (wantId !== undefined && wants.length === 0) throw noSuchWant();
  const wantIds = wants.filter((want) => want.cardId !== null).map((want) => want.id);
  const offered = offeredItems(db, inArray(wantItems.id, wantIds));
  const { rows, next } =
    showId === undefined
      ? await findNewest(db, offered, { after, limit })
      : { rows: await findAtShow(db, offered, showId), next: null };
  const listings = await loadTiles(
    view,
    rows.map(({ id }) => id),
  );
  return {
    matches: listings.flatMap((found) => {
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

async function findNewest(db: Reader, offered: Offered, { after, limit }: Page) {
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

async function findAtShow(db: Reader, offered: Offered, showId: string) {
  await loadShow(db, showId); // 404 for a show that does not exist
  // The booths in a query of their own. Postgres has not counted those of a new show yet, takes them for one and
  // then goes through all of them again for each item that fits. That took longer than a request may.
  const { sellerId, isNext, tableNumber } = publicBooths;
  const tables = await db
    .select({ sellerId, isNext, tableNumber })
    .from(publicBooths)
    .where(eq(publicBooths.showId, showId));
  const tableOf = new Map(tables.map((table) => [table.sellerId, table.tableNumber]));
  const isOf = (some: typeof tables) =>
    inArray(
      listing.sellerId,
      some.map((table) => table.sellerId),
    );
  const found = await db
    .select({ ...columnsOf(offered), sellerId: listing.sellerId })
    .from(offered)
    .innerJoin(listing, eq(listing.itemId, offered.itemId))
    .leftJoin(wantMatches, isTold(offered))
    // The rule of isAtBooth.
    .where(and(isOf(tables), or(isOf(tables.filter((table) => table.isNext)), not(isForNextShow))))
    .groupBy(offered.itemId, listing.sellerId);
  return found
    .map((match) => ({ ...match, table: tableOf.get(match.sellerId) ?? null }))
    .toSorted((a, b) => compareTables(a.table, b.table) || (a.id < b.id ? -1 : 1))
    .slice(0, MOST_AT_A_SHOW);
}
