import {
  cards,
  type Database,
  items,
  publicSales,
  sealedProducts,
  sellerAccounts,
  users,
} from '@app/db';
import { type CardIdentity, readSearch, toBetterTsQuery, toTsQuery } from '@app/domain';
import {
  and,
  arrayContains,
  eq,
  exists,
  getTableColumns,
  gt,
  ilike,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import { FROM_SELLER, isCard } from './catalog.ts';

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

/**
 * What a seller typed in shows only while an item with it is published, or after a sale that everyone can see.
 * Without the second part the feed would link to pages that do not exist: an item that an admin has taken down
 * and put back is private from then on.
 */
const shows = (
  db: Reader,
  table: typeof cards | typeof sealedProducts,
  item: typeof items.cardId | typeof items.sealedProductId,
  sale: typeof publicSales.cardId | typeof publicSales.sealedProductId,
): SQL | undefined =>
  and(
    isNull(table.sellerId),
    or(
      ne(table.source, FROM_SELLER),
      exists(
        db
          .select({ one: sql`1` })
          .from(items)
          .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
          .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
          .where(
            and(eq(item, table.id), ne(items.visibility, 'private'), eq(users.status, 'active')),
          ),
      ),
      // "offset 0" makes Postgres ask for one card at a time. Without it each search reads all public sales.
      sql`exists (select from ${publicSales} where ${sale} = ${table.id} offset 0)`,
    ),
  );

export const isPublic = (db: Reader): SQL | undefined =>
  shows(db, cards, items.cardId, publicSales.cardId);
export const isPublicBox = (db: Reader): SQL | undefined =>
  shows(db, sealedProducts, items.sealedProductId, publicSales.sealedProductId);

/** What only one copy can have: a grade, a serial number, or being raw. */
const isAboutCopy = (meaning: string) => /^(?:g:|s:|is:(?:raw|graded|numbered)$)/.test(meaning);

/** Each one is looked up in every card that was found. The title of a slab has one or two. */
const MOST_NAMES = 5;

/**
 * For someone who types what they see on the card in their hand. A grade or a serial number belongs to their
 * copy and not to the card, so it leaves no card out. Some of these words can mean the card too, such as
 * "authentic" for SP Authentic. So a card that has them is a better match.
 */
function readCardSearch(typed: string) {
  const { needs, not } = readSearch(typed);
  const { card = [], copy = [] } = Object.groupBy(needs, ({ anyOf }) =>
    anyOf.some(isAboutCopy) ? 'copy' : 'card',
  );
  return {
    words: toTsQuery({ needs: card, not }),
    better: toBetterTsQuery({ needs: card, not }),
    /** What each of the words about the copy means as a word of the card. */
    names: copy
      .map(({ anyOf }) => anyOf.filter((meaning) => !isAboutCopy(meaning)))
      .filter((meanings) => meanings.length > 0)
      .slice(0, MOST_NAMES),
  };
}

const has = (query: string) =>
  sql`app.card_words(${cards.searchWords}, ${cards.isAutograph}, ${cards.isRookie}) @@ ${query}::tsquery`;

/** The cards that have all these words, for a list in another order. */
export function hasCardWords(typed: string): SQL | undefined {
  const { words } = readCardSearch(typed);
  return words === undefined ? undefined : has(words);
}

export async function listCards(db: Reader, filter: CardFilter) {
  const same = (
    column: typeof cards.brand | typeof cards.setName | typeof cards.cardNumber,
    text: string | undefined,
  ) => (text === undefined ? undefined : sql`lower(${column}) = lower(${text})`);
  const search = filter.q === undefined ? undefined : readCardSearch(filter.q);
  // In the column and not with has(), which makes all words of the card again for each name.
  const hasName = (meanings: string[]) =>
    or(...meanings.map((words) => arrayContains(cards.searchWords, words.split(' '))));
  const lacks = [
    ...(search?.better === undefined ? [] : [has(search.better)]),
    ...(search?.names.map(hasName) ?? []),
  ].map((wish) => sql`(not ${wish})::int`);
  const lacksCount = lacks.length === 0 ? [] : [sql`(${sql.join(lacks, sql` + `)})`];
  // With a search, the card that lacks the least comes first. The id makes the order complete.
  const place = sql.join(
    search === undefined ? [cards.id] : [...lacksCount, cards.extraWords, cards.id],
    sql`, `,
  );
  // The place of the last card of the page before. When that card is gone or hidden by now, the list ends:
  // its place would tell which words it has.
  const last = sql`select ${place} from ${cards} where ${cards.id} = ${filter.after} and ${isPublic(db)}`;
  const fits = and(
    isNull(cards.sellerId),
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
  );
  if (search === undefined) {
    // The index of the ids has this order, so Postgres stops by itself when the page is full.
    const isShown = and(isPublic(db), fits);
    return db.select().from(cards).where(isShown).orderBy(cards.id).limit(filter.limit);
  }
  // Whether a card is public takes three more tables. The order in here is not one too many: it makes Postgres sort
  // first, and then ask that only until the page is full. Without it Postgres asks for all 60,000 cards that "psa 10"
  // leaves in.
  const found = db
    .select({
      id: cards.id,
      extraWords: cards.extraWords,
      lacking: sql<number>`${lacksCount[0] ?? sql`0`}`.as('lacking'),
    })
    .from(cards)
    .where(fits)
    .orderBy(place)
    .as('found');
  return db
    .select(getTableColumns(cards))
    .from(found)
    .innerJoin(cards, eq(cards.id, found.id))
    .where(isPublic(db))
    .orderBy(found.lacking, found.extraWords, found.id)
    .limit(filter.limit);
}

/** Also with the id of a card that was joined to this one. Use the id of the answer from there on. */
export async function findPublicCard(db: Reader, cardId: string) {
  const [card] = await db
    .select()
    .from(cards)
    .where(and(isCard(cardId), isPublic(db)))
    .prepare('public_card') // see readListings()
    .execute();
  return card;
}

export async function findPublicBox(db: Reader, boxId: string) {
  const [box] = await db
    .select()
    .from(sealedProducts)
    .where(and(eq(sealedProducts.id, boxId), isPublicBox(db)));
  return box;
}

/** For LIKE: a % or a _ that somebody has typed is only a letter. */
export function withoutWildcards(text: string): string {
  return text.replaceAll(/[\\%_]/g, String.raw`\$&`);
}
