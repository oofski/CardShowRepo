import { businessConfig } from '@app/config';
import { bidAfter, type BidEnded } from '@app/domain';
import { and, asc, eq, gt, inArray, isNull, lte, or, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { writeAudit } from './audit.ts';
import { tell } from './news.ts';
import type { Transaction } from './pool.ts';
import { bids } from './schema/index.ts';

/** At this moment, for whoever changes one. As with offers, the job that writes the end down can be late. */
export const isBidOpen = and(eq(bids.status, 'open'), gt(bids.expiresAt, sql`now()`));

/** The last full hour, unless the setting says something else. */
export const bidsShownAt = sql<Date>`date_bin(make_interval(mins => ${businessConfig.bids.shownEveryMinutes}), now(), timestamptz 'epoch')`;
/**
 * As everyone sees it, the sellers too. All changes show at the same moment, so nobody can tell from the time
 * which bids belong to one person.
 */
export const isBidShown = and(
  lte(bids.createdAt, bidsShownAt),
  gt(bids.expiresAt, bidsShownAt),
  or(isNull(bids.endedAt), gt(bids.endedAt, bidsShownAt)),
);

/**
 * Which bids others see, for a query with bids and their bidders: the page of a card, the list for a seller and the
 * news about it. It asks nothing else about the bidder, and not who is asking. A bid that is missing in one of
 * them, or for one person, would tell who made it. The name of someone who is suspended goes at once.
 */
export const isBidPublic = (statusOfBidder: AnyPgColumn) =>
  and(isBidShown, or(bids.isAnonymous, eq(statusOfBidder, 'active')));

/**
 * Ends open bids that come to nothing, and gives back which. A bid is the last lock before the lists of news:
 * the caller takes no lock of an item or a card after it.
 */
export async function endBids(
  tx: Transaction,
  actorId: string | null,
  where: SQL | undefined,
  end: { status: 'withdrawn' | 'expired'; endedBecause: BidEnded },
): Promise<string[]> {
  const status = bidAfter('open', end.status);
  if (status === undefined) throw new Error(`An open bid cannot be ${end.status}`);
  // In one order, because one request can end all bids of a person, and another all bids for a card.
  const open = await tx
    .select({ id: bids.id, buyerId: bids.buyerId })
    .from(bids)
    .where(and(eq(bids.status, 'open'), where))
    .orderBy(asc(bids.id))
    .for('update');
  const ids = open.map(({ id }) => id);
  if (ids.length === 0) return ids;
  await tx
    .update(bids)
    .set({ ...end, status, endedAt: sql`now()` })
    .where(inArray(bids.id, ids));
  await writeAudit(
    tx,
    ids.map((entityId) => ({
      actorId,
      action: `bid.${end.status}`,
      entity: 'bid' as const,
      entityId,
      before: { status: 'open' },
      after: { ...end },
    })),
  );
  // Whoever has ended it themselves knows. A suspended person learns it from us in another way.
  if (end.endedBecause === 'time' || end.endedBecause === 'card_corrected') {
    const ended = { kind: 'bid_ended', by: null, to: 'person' } as const;
    await tell(
      tx,
      open.map(({ id, buyerId }) => ({ ...ended, userId: buyerId, groupId: id, refId: id })),
    );
  }
  return ids;
}

/** Nobody may get another card than the one that they bid for. The caller holds the card or the box. */
export const closeBidsFor = (
  tx: Transaction,
  actorId: string,
  product: { cardId: string } | { sealedProductId: string },
): Promise<string[]> =>
  endBids(
    tx,
    actorId,
    'cardId' in product
      ? eq(bids.cardId, product.cardId)
      : eq(bids.sealedProductId, product.sealedProductId),
    { status: 'expired', endedBecause: 'card_corrected' },
  );

/** Writes down which bids are over, for a job. It never waits. 0 = nothing is left. */
export async function settleBids(tx: Transaction, limit: number): Promise<number> {
  const due = await tx
    .select({ id: bids.id })
    .from(bids)
    .where(and(eq(bids.status, 'open'), lte(bids.expiresAt, sql`now()`)))
    .orderBy(asc(bids.id))
    .limit(limit)
    .for('update', { skipLocked: true });
  const isDue = inArray(
    bids.id,
    due.map(({ id }) => id),
  );
  await endBids(tx, null, isDue, { status: 'expired', endedBecause: 'time' });
  return due.length;
}
