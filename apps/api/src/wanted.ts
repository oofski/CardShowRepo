import { businessConfig } from '@app/config';
import { cards, type Database, wantedCards } from '@app/db';
import type { CardIdentity } from '@app/domain';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';

import type { ViewDependencies } from './deal-views.ts';
import { loadTiles } from './listings.ts';
import { loadOffered } from './market.ts';
import { slabOf } from './slabs.ts';

type Reader = Pick<Database, 'select' | 'execute'>;

/**
 * "What people want" (D76): the numbers of the last full hour, and with them what somebody can buy at this moment. A card
 * without a copy for sale is not in it. The same for everybody. Nothing of a want is read here, only what countPeople() has
 * written.
 *
 * The order goes by what shows, and never by the number behind it.
 */
export async function loadWanted(
  view: ViewDependencies & { db: Reader },
  sport: CardIdentity['sport'] | undefined,
) {
  const { db } = view;
  const { cards: most, fromCards, since } = businessConfig.wanted;
  if (since === null) return { cards: [] }; // and not the last list, as long as the job has not run
  const { people, sold, changeBps, grader, grade } = wantedCards;
  const rows = await db
    .select({ cardId: cards.id, grader, grade, people, sold, changeBps })
    .from(wantedCards)
    .innerJoin(
      cards,
      and(
        eq(cards.identityKey, wantedCards.productKey),
        eq(cards.player, wantedCards.player),
        isNull(cards.sellerId),
      ),
    )
    .where(sport === undefined ? undefined : eq(cards.sport, sport))
    .orderBy(desc(people), sql`${sold} desc nulls last`, asc(cards.id))
    .limit(most * 2);
  const copiesOf = (row: (typeof rows)[number]) => ({ cardId: row.cardId, slab: slabOf(row) });
  const offered = await loadOffered(db, rows.map(copiesOf));
  const found = rows
    .map((row) => ({ ...row, now: offered(copiesOf(row)) }))
    .filter(({ now }) => now.cheapestId !== null)
    .slice(0, most);
  if (found.length < fromCards) return { cards: [] };
  const tiles = await loadTiles(
    view,
    found.flatMap(({ now }) => now.cheapestId ?? []),
  );
  const list = found.flatMap(({ now, ...row }) => {
    // It can have got another price, or be gone, since the question before.
    const listing = tiles.find(({ id }) => id === now.cheapestId);
    if (listing === undefined || listing.price.cents === null || listing.isOnHold) return [];
    return {
      wantedBy: row.people,
      listing,
      lowestCents: listing.price.cents,
      highestBidCents: now.highestBidCents,
      ...(row.sold !== null && { soldIn30Days: row.sold }),
      ...(row.changeBps !== null && { priceChangeBps: row.changeBps }),
    };
  });
  return { cards: list.length < fromCards ? [] : list };
}
