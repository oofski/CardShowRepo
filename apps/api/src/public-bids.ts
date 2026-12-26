import { businessConfig } from '@app/config';
import { bids, type Database, isBidShown } from '@app/db';
import { and, eq, lte, or, sql } from 'drizzle-orm';

import { buyers } from './contacts.ts';

/**
 * Which bids others see, for a query with bids and buyers: the page of a card and the list for a seller. It asks
 * nothing else about the bidder, and not who is asking. A bid that is missing in one of the two lists, or for
 * one person, would tell who made it. The name of someone who is suspended goes at once.
 */
export const isBidPublic = and(isBidShown, or(bids.isAnonymous, eq(buyers.status, 'active')));

/** null = anonymous. There is never a number or a colour for them, and nothing that two of their bids share. */
export const viewBidder = (
  isAnonymous: boolean,
  { handle, displayName }: { handle: string; displayName: string },
) => (isAnonymous ? null : { handle, displayName });

/**
 * The highest bids for a card or a box by grade, as they were at the last full hour, and how many there are.
 * Without an id, an age or a time: each of them would show which bids belong together. Where two are the same,
 * the ones with a name come first, by name, because the order of the table would tell too.
 */
export async function loadPublicBids(
  db: Pick<Database, 'select'>,
  product: { cardId: string } | { sealedProductId: string },
) {
  const isIt =
    'cardId' in product
      ? eq(bids.cardId, product.cardId)
      : eq(bids.sealedProductId, product.sealedProductId);
  const name = sql`case when ${bids.isAnonymous} then null else ${buyers.handle} end`;
  const ranked = db
    .select({
      grader: bids.grader,
      grade: bids.grade,
      amountCents: bids.amountCents,
      isAnonymous: bids.isAnonymous,
      handle: buyers.handle,
      displayName: buyers.displayName,
      place: sql<number>`row_number() over (partition by ${bids.grader}, ${bids.grade}
        order by ${bids.amountCents} desc, ${name})`.as('place'),
      count: sql<number>`count(*) over (partition by ${bids.grader}, ${bids.grade})::int`.as(
        'count',
      ),
    })
    .from(bids)
    .innerJoin(buyers, eq(buyers.id, bids.buyerId))
    .where(and(isIt, isBidPublic))
    .as('ranked');
  const rows = await db
    .select()
    .from(ranked)
    .where(lte(ranked.place, businessConfig.bids.shownPerGrade))
    .orderBy(ranked.grader, ranked.grade, ranked.place);
  const groups = Map.groupBy(rows, ({ grader, grade }) => `${grader} ${grade}`);
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (first === undefined) return [];
    const { grader, grade, count } = first;
    return {
      slab: grader === null || grade === null ? null : { grader, grade },
      count,
      highest: group.map((bid) => ({
        amountCents: bid.amountCents,
        bidder: viewBidder(bid.isAnonymous, bid),
      })),
    };
  });
}
