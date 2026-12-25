import { cards, type Database, items, sellerAccounts, users } from '@app/db';
import { type CardIdentity, readSearch, toBetterTsQuery, toTsQuery } from '@app/domain';
import { and, eq, exists, gt, ilike, isNull, ne, or, type SQL, sql } from 'drizzle-orm';

import { FROM_SELLER } from './catalog.ts';

type Reader = Pick<Database, 'select'>;

export interface CardFilter {
  /** Words, as someone types them. */
  q?: string | undefined;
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

/** What only one copy can have: a grade, a serial number, or being raw. */
const isAboutCopy = (meaning: string) => /^(?:g:|s:|is:(?:raw|graded|numbered)$)/.test(meaning);

/**
 * For someone who types what they see on the card in their hand. A grade or a serial number belongs to their
 * copy and not to the card, so it leaves no card out. Some of these words can mean the card too, such as
 * "authentic" for SP Authentic. Cards that have them come first.
 */
function readCardSearch(typed: string) {
  const { needs, not } = readSearch(typed);
  const { card = [], copy = [] } = Object.groupBy(needs, ({ anyOf }) =>
    anyOf.some(isAboutCopy) ? 'copy' : 'card',
  );
  const names = copy.flatMap(({ anyOf }) => anyOf.filter((meaning) => !isAboutCopy(meaning)));
  // An empty "later" says that this is not needed, only better.
  const better = names.length === 0 ? card : [...card, { anyOf: names, later: [] }];
  return {
    words: toTsQuery({ needs: card, not }),
    better: toBetterTsQuery({ needs: better, not }),
  };
}

export async function listCards(db: Reader, filter: CardFilter) {
  const same = (
    column: typeof cards.brand | typeof cards.setName | typeof cards.cardNumber,
    text: string | undefined,
  ) => (text === undefined ? undefined : sql`lower(${column}) = lower(${text})`);
  const search = filter.q === undefined ? undefined : readCardSearch(filter.q);
  const has = (query: string) =>
    sql`app.card_words(${cards.searchWords}, ${cards.isAutograph}, ${cards.isRookie}) @@ ${query}::tsquery`;
  const isWorse = search?.better === undefined ? [] : [sql`not ${has(search.better)}`];
  // With a search, the best match comes first. The id makes the order complete.
  const place = sql.join(
    search === undefined ? [cards.id] : [...isWorse, cards.extraWords, cards.id],
    sql`, `,
  );
  // The place of the last card of the page before. When that card is gone by now, the list ends.
  const last = sql`select ${place} from ${cards} where ${cards.id} = ${filter.after}`;
  return db
    .select()
    .from(cards)
    .where(
      and(
        isPublic(db),
        search?.words === undefined ? undefined : has(search.words),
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
        filter.after === undefined
          ? undefined
          : search === undefined
            ? gt(cards.id, filter.after)
            : sql`(${place}) > (${last})`,
      ),
    )
    .orderBy(place)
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
