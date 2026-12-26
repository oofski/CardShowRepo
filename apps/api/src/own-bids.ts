import { businessConfig } from '@app/config';
import { bids, bidsShownAt, type Database, isBidOpen, offers } from '@app/db';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';

import { noSuchBid } from './bids.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { slabOf } from './slabs.ts';

type Reader = Pick<Database, 'select'>;

/** Made since the last full hour, so that only the bidder sees it. */
const isHidden = sql`${isBidOpen} and ${bids.createdAt} > ${bidsShownAt}`;
const nextStep = sql`${bidsShownAt} + make_interval(mins => ${businessConfig.bids.shownEveryMinutes})`;

/** Bids as their bidder sees them, the newest first. */
async function readBids(db: Reader, where: SQL | undefined, { after, limit }: Page) {
  const shownFrom: SQL<Date | null> = sql`case when ${isHidden} then ${nextStep} end`.mapWith(
    bids.createdAt,
  );
  const rows = await db
    .select({
      bid: bids,
      isOpen: sql<boolean>`${isBidOpen}`,
      shownFrom,
      offerId: offers.id,
      microseconds: microsecondsOf(bids.createdAt),
    })
    .from(bids)
    .leftJoin(offers, eq(offers.bidId, bids.id))
    .where(and(where, comesAfter(bids.createdAt, bids.id, after)))
    .orderBy(desc(bids.createdAt), desc(bids.id))
    .limit(limit + 1);
  const page = cutPage(rows, limit, ({ bid, microseconds }) => ({ id: bid.id, microseconds }));
  return {
    bids: page.rows.map(({ bid, isOpen, shownFrom: from, offerId }) => {
      const isOver = bid.status === 'open' && !isOpen; // nobody has written it down yet
      return {
        id: bid.id,
        cardId: bid.cardId,
        sealedProductId: bid.sealedProductId,
        slab: slabOf(bid),
        title: bid.title,
        amountCents: bid.amountCents,
        currency: bid.currency,
        isAnonymous: bid.isAnonymous,
        status: isOver ? ('expired' as const) : bid.status,
        endedBecause: isOver ? ('time' as const) : bid.endedBecause,
        expiresAt: bid.expiresAt,
        shownFrom: from,
        offerId,
        createdAt: bid.createdAt,
      };
    }),
    next: page.next,
  };
}

export const listBids = (
  db: Reader,
  buyerId: string,
  { tab, ...page }: Page & { tab: 'open' | 'closed' },
) => {
  const isInTab = tab === 'open' ? isBidOpen : sql`not (${isBidOpen})`;
  return readBids(db, and(eq(bids.buyerId, buyerId), isInTab), page);
};

export async function loadBid(db: Reader, buyerId: string, bidId: string) {
  const isTheirs = and(eq(bids.id, bidId), eq(bids.buyerId, buyerId));
  const [bid] = (await readBids(db, isTheirs, { limit: 1 })).bids;
  if (bid === undefined) throw noSuchBid();
  return bid;
}
