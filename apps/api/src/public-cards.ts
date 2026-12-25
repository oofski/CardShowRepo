import { cards, type Database, items, sellerAccounts, users } from '@app/db';
import type { CardIdentity } from '@app/domain';
import { and, asc, eq, exists, ilike, isNull, ne, or, type SQL, sql } from 'drizzle-orm';

import { FROM_SELLER } from './catalog.ts';

type Reader = Pick<Database, 'select'>;

export interface CardFilter {
  sport?: CardIdentity['sport'] | undefined;
  brand?: string | undefined;
  year?: string | undefined;
  setName?: string | undefined;
  cardNumber?: string | undefined;
  player?: string | undefined;
  makerCode?: string | undefined;
  after?: string | undefined;
  limit: number;
}

/** What a seller typed in shows only while an item with it is published. */
const isPublic = (db: Reader): SQL | undefined =>
  and(
    isNull(cards.sellerId),
    or(
      ne(cards.source, FROM_SELLER),
      exists(
        db
          .select({ one: sql`1` })
          .from(items)
          .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
          .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
          .where(
            and(
              eq(items.cardId, cards.id),
              ne(items.visibility, 'private'),
              eq(users.status, 'active'),
            ),
          ),
      ),
    ),
  );

export async function listCards(db: Reader, filter: CardFilter) {
  const same = (
    column: typeof cards.brand | typeof cards.setName | typeof cards.cardNumber,
    text: string | undefined,
  ) => (text === undefined ? undefined : sql`lower(${column}) = lower(${text})`);
  return db
    .select()
    .from(cards)
    .where(
      and(
        isPublic(db),
        filter.sport === undefined ? undefined : eq(cards.sport, filter.sport),
        filter.makerCode === undefined ? undefined : eq(cards.makerCode, filter.makerCode),
        // 2018 finds the season 2018-19 too.
        filter.year === undefined ? undefined : ilike(cards.year, `${filter.year}%`),
        filter.player === undefined
          ? undefined
          : ilike(cards.player, `%${withoutWildcards(filter.player)}%`),
        same(cards.brand, filter.brand),
        same(cards.setName, filter.setName),
        same(cards.cardNumber, filter.cardNumber),
        filter.after === undefined ? undefined : sql`${cards.id} > ${filter.after}`,
      ),
    )
    .orderBy(asc(cards.id))
    .limit(filter.limit);
}

export async function findPublicCard(db: Reader, cardId: string) {
  const [card] = await db
    .select()
    .from(cards)
    .where(and(eq(cards.id, cardId), isPublic(db)));
  return card;
}

function withoutWildcards(text: string): string {
  return text.replaceAll(/[\\%_]/g, String.raw`\$&`);
}
