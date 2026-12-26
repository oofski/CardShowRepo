import { businessConfig } from '@app/config';
import { cards, type Database, items, publicBooths, sellerAccounts, users } from '@app/db';
import {
  type CardIdentity,
  correctSearch,
  readSearch,
  type Search,
  toBetterTsQuery,
  toTsQuery,
} from '@app/domain';
import { and, type Column, eq, type SQL, sql } from 'drizzle-orm';

import { isCard } from './catalog.ts';
import { badQuery, HttpError } from './errors.ts';
import { isAtBooth, listing, SHIPS_FROM_LEVEL } from './listings.ts';
import { hasSlab, readSlabQuery, type SlabQuery } from './slabs.ts';

type Reader = Pick<Database, 'select' | 'execute'>;

export const LISTING_SORTS = ['recommended', 'newest', 'price_low', 'price_high'] as const;
type Sort = (typeof LISTING_SORTS)[number];

/** A flag is either 'true' or left out. */
type Flag = 'true' | undefined;

export interface ListingFilter extends SlabQuery {
  q?: string | undefined;
  cardId?: string | undefined;
  sealedProductId?: string | undefined;
  sport?: CardIdentity['sport'] | undefined;
  graded?: Flag;
  autograph?: Flag;
  rookie?: Flag;
  ships?: Flag;
  priced?: Flag;
  minPriceCents?: number | undefined;
  maxPriceCents?: number | undefined;
  minYear?: number | undefined;
  maxYear?: number | undefined;
  /** A handle. */
  seller?: string | undefined;
  showId?: string | undefined;
  boothId?: string | undefined;
  sort: Sort;
  after?: string | undefined;
  limit: number;
}

export interface FoundListings {
  /** One page, in its order. */
  itemIds: string[];
  total: { count: number; isMore: boolean };
  /** Words that nobody has, and what was searched instead. */
  corrections: { typed: string; used: string[] }[];
  next: string | null;
}

const NOTHING: FoundListings = {
  itemIds: [],
  total: { count: 0, isMore: false },
  corrections: [],
  next: null,
};

/** The listings that fit: one page of them, and how many there are. */
export async function findListings(
  db: Reader,
  knownWords: () => Promise<readonly string[]>,
  filter: ListingFilter,
): Promise<FoundListings> {
  const { countUpTo } = businessConfig.search;
  let search = readSearch(filter.q ?? '');
  const order = filter.sort === 'recommended' && search.needs.length > 0 ? 'match' : filter.sort;
  const after = filter.after === undefined ? undefined : readCursor(filter.after, order);
  const isProduct = readProduct(filter);
  const places = await findPlaces(db, filter);
  if (places?.length === 0) return NOTHING;

  let fits = and(isProduct, conditionsOf(filter, search, places));
  let count = await countListings(db, fits, countUpTo + 1);
  if (count === 0) {
    if (search.needs.length === 0) return NOTHING; // nobody typed a word that could be wrong
    search = correctSearch(search, await knownWords());
    if (!search.needs.some((need) => need.correctedTo !== undefined)) return NOTHING;
    fits = and(isProduct, conditionsOf(filter, search, places));
    count = await countListings(db, fits, countUpTo + 1);
    if (count === 0) return NOTHING;
  }

  const rows = await loadPage(db, {
    keys: order === 'match' ? await matchKeys(db, search, fits) : [KEYS[order]],
    direction: order === 'price_low' ? 'asc' : 'desc',
    fits,
    // The same condition again, so that a walk by price begins at the lowest or highest price.
    range: order.startsWith('price') ? priceRange(filter) : undefined,
    after,
    isMany: count > countUpTo,
    wanted: filter.limit + 1, // one more tells whether there is a next page
  });
  const last = rows.length > filter.limit ? rows[filter.limit - 1] : undefined;
  return {
    itemIds: rows.slice(0, filter.limit).map((row) => row.item_id),
    total: { count: Math.min(count, countUpTo), isMore: count > countUpTo },
    corrections: search.needs.flatMap(({ word, correctedTo }) =>
      word !== undefined && correctedTo !== undefined ? [{ typed: word, used: correctedTo }] : [],
    ),
    next: last === undefined ? null : writeCursor(order, last),
  };
}

/**
 * The booths that a filter names. A seller alone is like a booth with everything they have. undefined = the
 * filter names none. A query of its own, because Postgres plans the search better when it knows how many
 * booths there are.
 */
async function findPlaces(db: Reader, { seller, showId, boothId }: ListingFilter) {
  const isSeller = and(
    seller === undefined ? undefined : eq(users.handle, seller),
    eq(users.status, 'active'),
  );
  if (showId === undefined && boothId === undefined) {
    if (seller === undefined) return undefined;
    return db
      .select({ sellerId: sellerAccounts.id, isNext: sql<boolean>`true` })
      .from(sellerAccounts)
      .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
      .where(isSeller);
  }
  return db
    .select({ sellerId: publicBooths.sellerId, isNext: publicBooths.isNext })
    .from(publicBooths)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, publicBooths.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(
      and(
        isSeller,
        showId === undefined ? undefined : eq(publicBooths.showId, showId),
        boothId === undefined ? undefined : eq(publicBooths.id, boothId),
      ),
    );
}
type Places = Awaited<ReturnType<typeof findPlaces>>;

/** The page and the count both use this, so that all pages together have as many listings as the count says. */
function conditionsOf(filter: ListingFilter, search: Search, places: Places): SQL | undefined {
  const { minYear, maxYear } = filter;
  const words = [
    toTsQuery({ needs: search.needs, not: [] }),
    filter.sport && `'=${filter.sport}'`,
    filter.graded && "'is:graded'",
    filter.autograph && "'is:auto'",
    filter.rookie && "'is:rookie'",
    filter.ships && "'=ships'",
    filter.priced && "'=priced'",
  ].filter((part) => part !== undefined);
  return and(
    words.length === 0 ? undefined : hasWords(words.join(' & ')),
    // Apart from the others, because the index is slow at finding what does not have a word.
    ...search.not.map((needs) => sql`not ${hasWords(toTsQuery({ needs, not: [] }) ?? '')}`),
    priceRange(filter),
    minYear === undefined ? undefined : sql`${listing.year} >= ${minYear}`,
    maxYear === undefined ? undefined : sql`${listing.year} <= ${maxYear}`,
    places === undefined ? undefined : isAtOneOf(places),
    // The tag =ships does not know when an owner loses the level.
    sql`${listing.sellerId} not in (${sql.raw(
      sellersWhere(`owner.status = 'suspended'
        ${filter.ships ? `or owner.verification_level < ${SHIPS_FROM_LEVEL}` : ''}`),
    )})`,
  );
}

/**
 * The copies of one card or box, also with the id of a card that was joined to this one. Not by their words, because
 * those of a 9 are also in a 9 OC.
 */
function readProduct(filter: ListingFilter): SQL | undefined {
  const { cardId, sealedProductId } = filter;
  const slab = readSlabQuery(filter);
  if (slab !== undefined && cardId === undefined) throw badQuery('/cardId', 'required');
  if (cardId === undefined && sealedProductId === undefined) return undefined;
  const isIt = and(
    cardId === undefined
      ? undefined
      : sql`${items.cardId} = (select ${cards.id} from ${cards} where ${isCard(cardId)})`,
    sealedProductId === undefined ? undefined : eq(items.sealedProductId, sealedProductId),
    hasSlab(items, slab),
  );
  return sql`${listing.itemId} in (select id from ${items} where ${isIt})`;
}

/** Inside a query of its own, so that Postgres expects few matches and always uses the index of the words. */
const hasWords = (tsQuery: string) => sql`${listing.words} @@ (select ${tsQuery}::tsquery)`;

// As in the indexes: what has no price comes last in both directions.
const NO_PRICE = 2_147_483_647;
const priceLow = sql`coalesce(${listing.priceCents}, ${sql.raw(String(NO_PRICE))})`;
const priceHigh = sql`coalesce(${listing.priceCents}, -1)`;

/** Never fits what has no price, and a teaser has none in this table. */
function priceRange({ sort, minPriceCents, maxPriceCents }: ListingFilter): SQL | undefined {
  if (minPriceCents === undefined && maxPriceCents === undefined) return undefined;
  const price = sort === 'price_high' ? priceHigh : priceLow;
  return sql`${price} between ${minPriceCents ?? 0} and ${maxPriceCents ?? NO_PRICE - 1}`;
}

function isAtOneOf(places: NonNullable<Places>): SQL {
  const sellerIds = sql.param(places.map((place) => place.sellerId));
  const isNext = sql.param(places.map((place) => place.isNext));
  // The first condition says nothing new, but it lets Postgres use the index of the sellers.
  return sql`${listing.sellerId} = any(${sellerIds}::uuid[]) and exists (
    select from unnest(${sellerIds}::uuid[], ${isNext}::boolean[]) as public_booths (seller_id, is_next)
    where ${isAtBooth})`;
}

/** A text, because ts_stat() needs one. */
const sellersWhere = (condition: string) => `
  select account.id from app.seller_accounts account
  join app.users owner on owner.id = account.owner_user_id where ${condition}`;

async function countListings(db: Reader, fits: SQL | undefined, limit: number): Promise<number> {
  const { rows } = await db.execute<{ count: number }>(sql`
    select count(*)::int as count
    from (select from app.listings as listing where ${fits} limit ${limit}) as found`);
  return rows[0]?.count ?? 0;
}

/** Something to order by. The last key of an order is that of an index. */
interface Key {
  by: SQL;
  /** The same as a whole number, for the cursor. */
  toNumber: SQL;
  fromNumber: (value: string) => SQL;
  /** What comes first, for a key that groups. */
  best?: string;
}

const numberKey = (by: SQL): Key => ({
  by,
  toNumber: by,
  fromNumber: (value) => sql`${value}::bigint`,
});
/** In microseconds, because a Date only has milliseconds. */
const timeKey = (by: Column): Key => ({
  by: sql`${by}`,
  toNumber: sql`(extract(epoch from ${by}) * 1000000)::bigint`,
  fromNumber: (value) => sql`timestamptz 'epoch' + ${value}::bigint * interval '1 microsecond'`,
});

const KEYS: Record<Sort, Key> = {
  recommended: timeKey(listing.recommendedAt),
  newest: timeKey(listing.listedAt),
  price_low: numberKey(priceLow),
  price_high: numberKey(priceHigh),
};

/**
 * The recommended order with a text: what fits it best, then what has the fewest words that nobody asked
 * for, and then as without a text.
 */
async function matchKeys(db: Reader, search: Search, fits: SQL | undefined): Promise<Key[]> {
  const better = toBetterTsQuery(search);
  // Nothing fits "pan" better than Panini does, unless there is a Pan.
  const hasBetter =
    better !== undefined && (await countListings(db, and(hasWords(better), fits), 1)) > 0;
  return [
    hasBetter
      ? { ...numberKey(sql`(${hasWords(better)})::int`), best: '1' }
      : { ...numberKey(sql`0::int`), best: '0' },
    { ...numberKey(sql`-${listing.extraWords}`), best: '0' },
    KEYS.recommended,
  ];
}

interface Page {
  keys: Key[];
  direction: 'asc' | 'desc';
  fits: SQL | undefined;
  range: SQL | undefined;
  after: Cursor | undefined;
  isMany: boolean;
  wanted: number;
}

interface Row extends Record<string, unknown> {
  item_id: string;
  /** The keys as numbers. */
  place: string[];
}

async function loadPage(db: Reader, page: Page): Promise<Row[]> {
  const { keys, direction, fits, range, after, isMany, wanted } = page;
  const inOrder = (of: Key[]) =>
    join(
      [...of.map((key) => key.by), listing.itemId].map((by) => sql`${by} ${sql.raw(direction)}`),
    );
  const isAfter = (of: Key[]) => {
    if (after === undefined) return undefined;
    const place = of.map((key) => key.fromNumber(after.place[keys.indexOf(key)] ?? ''));
    return sql`(${join([...of.map((key) => key.by), listing.itemId])})
      ${sql.raw(direction === 'asc' ? '>' : '<')} (${join([...place, sql`${after.id}::uuid`])})`;
  };
  const load = async (source: SQL): Promise<Row[]> => {
    const { rows } = await db.execute<Row>(sql`
      select item_id, array[${join(keys.map((key) => key.toNumber))}]::text[] as place
      from (${source} order by ${inOrder(keys)} limit ${wanted}) as listing order by ${inOrder(keys)}`);
    return rows;
  };

  // When many fit, a short walk along an index usually fills the page. The listings that fit a text equally
  // well are in the order of an index too, so there it only looks for those that come next.
  if (isMany) {
    const [indexed, groups] = [keys.slice(-1), keys.slice(0, -1)];
    const isNextGroup = groups.map(
      ({ by, best }, at) => sql`${by} = ${after?.place[at] ?? best}::bigint`,
    );
    const rows = await load(sql`select * from (
      select * from app.listings as listing where ${and(sql`true`, isAfter(indexed), range)}
      order by ${inOrder(indexed)} limit ${businessConfig.search.walk}
    ) as listing where ${and(fits, ...isNextGroup)}`);
    if (rows.length === wanted) return rows;
  }
  // "offset 0" is what keeps Postgres from walking along the whole index after all. That can take a second.
  return load(sql`select * from (
    select * from app.listings as listing where ${and(isAfter(keys), fits)} offset 0
  ) as listing`);
}

const join = (parts: (SQL | Column)[]): SQL => sql.join(parts, sql`, `);

interface Cursor {
  place: string[];
  id: string;
}

/** Where a page ended. Anyone can read it, so it only has what the page shows and the time of the listing. */
function writeCursor(order: string, row: Row): string {
  return Buffer.from([order, ...row.place, row.item_id].join('|')).toString('base64url');
}

const CURSOR = /^(\w+)((?:\|-?\d{1,16})+)\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function readCursor(cursor: string, order: Sort | 'match'): Cursor {
  const [, name, numbers = '', id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  const place = numbers.split('|').slice(1);
  if (name !== order || place.length !== (order === 'match' ? 3 : 1) || id === undefined) {
    throw new HttpError(400, 'invalid_request', 'The request querystring is not valid', [
      { path: '/after', issue: 'not_a_cursor' },
    ]);
  }
  return { place, id };
}

/**
 * The words of everything that is public, to correct typing mistakes with. The first search that needs them
 * loads them, and whoever needs them meanwhile waits for the same query. Then they stay in memory for some
 * minutes.
 */
export function rememberKnownWords(db: Reader): () => Promise<readonly string[]> {
  let words: Promise<readonly string[]> | undefined;
  let loadedAt = 0;
  return () => {
    const { knownWordsMinutes } = businessConfig.search;
    if (words === undefined || Date.now() - loadedAt > knownWordsMinutes * 60_000) {
      const loading = loadKnownWords(db);
      loading.catch(() => {
        if (words === loading) words = undefined; // the next search tries again
      });
      words = loading;
      loadedAt = Date.now();
    }
    return words;
  };
}

/** Without tags and without words that have a kind, such as g:10. Nobody makes a mistake in those. */
async function loadKnownWords(db: Reader): Promise<string[]> {
  const suspended = sellersWhere("owner.status = 'suspended'");
  const words = `select words from app.listings where seller_id not in (${suspended})`;
  const { rows } = await db.execute<{ word: string }>(
    sql`select word from ts_stat(${words}) where word !~ '[=:]'`,
  );
  return rows.map((row) => row.word);
}
