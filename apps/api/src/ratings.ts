import { businessConfig } from '@app/config';
import {
  type Database,
  ratings,
  sellerAccounts,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import type { DealSide } from '@app/domain';
import { and, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';

import { type Actor, conflict, type Deal, type Locked } from './aftercare.ts';
import { HttpError } from './errors.ts';
import { idSchema } from './fields.ts';
import { hasShownCollection } from './public-collections.ts';

type Reader = Pick<Database, 'select'>;

export interface RatingSummary {
  average: number;
  count: number;
}
export const ratingSummarySchema = z
  .object({ average: z.number().describe('1 to 5 stars, with one decimal'), count: z.int() })
  .meta({ id: 'RatingSummary' });

const starsSchema = z.object({ stars: z.int(), comment: z.string().nullable() });
/** What the two sides of a sale see of its ratings. */
export const saleRatingsSchema = z.object({
  yours: starsSchema.nullable(),
  theirs: starsSchema
    .extend({ id: idSchema.describe('To report it') })
    .nullable()
    .describe('null until both have rated, or the time is over'),
  hasOtherRated: z.boolean(),
  until: z.date().nullable().describe('null = this sale cannot be rated yet, or never'),
});

const otherSide = (side: DealSide): DealSide => (side === 'buyer' ? 'seller' : 'buyer');

/** Until then someone can rate, and then what they said shows in any case. */
const ratableUntil = ({ sale }: Deal): Date | null =>
  sale.channel === 'online' && sale.state === 'completed' && sale.completedAt !== null
    ? new Date(sale.completedAt.getTime() + businessConfig.windows.ratingMinutes * 60_000)
    : null;

export function refuseRating(deal: Deal, you: DealSide): HttpError | undefined {
  if (deal.sale.channel !== 'online') {
    return conflict('not_online', 'Only online sales can be rated');
  }
  if (deal.ratings.some((rating) => rating.side === you)) {
    return conflict('already_rated', 'A rating cannot be changed');
  }
  const until = ratableUntil(deal);
  if (until === null) return conflict('not_completed', 'This sale is not completed');
  return until <= deal.now ? conflict('too_late', 'The time to rate is over') : undefined;
}

/** @returns whether it is new. Everyone who works for the seller has one together. */
export async function addRating(
  tx: Transaction,
  deal: Locked,
  { id: raterId, you: side }: Actor,
  { stars, comment = null }: { stars: number; comment?: string | null | undefined },
): Promise<boolean> {
  const mine = deal.ratings.find((rating) => rating.side === side);
  if (mine?.stars === stars && mine.comment === comment) return false;
  const refusal = refuseRating(deal, side);
  if (refusal !== undefined) throw refusal;
  const { id: saleId, buyerId, sellerId } = deal.sale;
  const [seller] = await tx
    .select({ ownerId: sellerAccounts.ownerUserId })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId));
  const rateeId = side === 'buyer' ? seller?.ownerId : buyerId;
  const until = ratableUntil(deal);
  if (!rateeId || until === null) throw new Error('An online sale without one of its sides');

  // Neither knows what the other said before both have said something. So nobody can take revenge.
  const isSecond = deal.ratings.length > 0;
  const [added] = await tx
    .insert(ratings)
    .values({
      saleId,
      side,
      raterId,
      rateeId,
      stars,
      comment,
      visibleAt: isSecond ? sql`now()` : until,
    })
    .returning({ id: ratings.id });
  if (added === undefined) throw new Error('The rating was not saved');
  if (isSecond) {
    await tx
      .update(ratings)
      .set({ visibleAt: sql`now()` })
      .where(eq(ratings.saleId, saleId));
  }
  await writeAudit(tx, {
    actorId: raterId,
    action: 'rating.added',
    entity: 'rating',
    entityId: added.id,
    after: { saleId, side, stars },
  });
  return true;
}

export function viewRatings(deal: Deal, you: DealSide): z.input<typeof saleRatingsSchema> {
  const of = (side: DealSide) => deal.ratings.find((rating) => rating.side === side);
  const [mine, other] = [of(you), of(otherSide(you))];
  const isShown = other !== undefined && other.removedAt === null && other.visibleAt <= deal.now;
  return {
    yours: mine === undefined ? null : { stars: mine.stars, comment: mine.comment },
    theirs: isShown ? { id: other.id, stars: other.stars, comment: other.comment } : null,
    hasOtherRated: other !== undefined,
    until: ratableUntil(deal),
  };
}

/** Both have rated, or the time is over, and no admin has taken it down. */
export const isVisible = and(isNull(ratings.removedAt), lte(ratings.visibleAt, sql`now()`));

/**
 * How others have rated these people, without those that nobody has rated.
 *
 * @param as the same person can sell and buy. Everyone may see how they are as a seller. How they are as a
 * buyer is only for sellers they deal with.
 */
export async function loadRatings(
  db: Reader,
  userIds: readonly string[],
  as: DealSide,
): Promise<Map<string, RatingSummary>> {
  if (userIds.length === 0) return new Map();
  const rows = await db
    .select({
      userId: ratings.rateeId,
      average: sql<number>`round(avg(${ratings.stars}), 1)::float8`,
      count: sql<number>`count(*)::int`,
    })
    .from(ratings)
    .where(and(inArray(ratings.rateeId, [...userIds]), eq(ratings.side, otherSide(as)), isVisible))
    .groupBy(ratings.rateeId);
  return new Map(rows.map(({ userId, ...summary }) => [userId, summary]));
}

/**
 * What everyone may read about a seller, the newest first. Never who wrote it, about what, or on which day:
 * whoever knows one sale could look for the rest. The place of a page is an id, because a time would tell.
 */
export async function listRatings(
  db: Reader,
  handle: string,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const [seller] = await db
    .select({ userId: users.id })
    .from(users)
    .innerJoin(sellerAccounts, eq(sellerAccounts.ownerUserId, users.id))
    .where(
      and(eq(users.handle, handle), eq(users.status, 'active'), eq(sellerAccounts.isShop, true)),
    );
  if (seller === undefined) throw new HttpError(404, 'not_found', 'There is no such seller');
  const { visibleAt, id } = ratings;
  const rows = await db
    .select({
      id,
      stars: ratings.stars,
      comment: ratings.comment,
      month: sql<string>`to_char(${visibleAt} at time zone 'UTC', 'YYYY-MM')`,
    })
    .from(ratings)
    .where(
      and(
        eq(ratings.rateeId, seller.userId),
        eq(ratings.side, 'buyer'),
        isVisible,
        after === undefined
          ? undefined
          : // Only a place in this list. With one of another seller the answer would tell which is older, and with
            // one that is not shown yet that it is there. One that was just taken down keeps its place.
            sql`(${visibleAt}, ${id}) < (select last.visible_at, last.id from app.ratings last
              where last.id = ${after} and last.ratee_id = ${seller.userId} and last.side = 'buyer'
                and last.visible_at <= now())`,
      ),
    )
    .orderBy(desc(visibleAt), desc(id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const summary = (await loadRatings(db, [seller.userId], 'seller')).get(seller.userId);
  return {
    average: summary?.average ?? null,
    count: summary?.count ?? 0,
    hasCollection: await hasShownCollection(db, seller.userId),
    ratings: page,
    next: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  };
}
