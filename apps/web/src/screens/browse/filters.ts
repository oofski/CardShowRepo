import type { Input } from '../../api/call.ts';

export type Filters = NonNullable<Input<'GET /v1/listings'>['query']>;

/** On one page of the grid. The pictures count, and not the data. */
export const TILES = 24;

/** As the API calls them. `after` and `limit` belong to a page and not to an address. */
const NAMES = [
  'q',
  'sport',
  'graded',
  'autograph',
  'rookie',
  'ships',
  'priced',
  'minPriceCents',
  'maxPriceCents',
  'minYear',
  'maxYear',
  'seller',
  'showId',
  'boothId',
  'cardId',
  'sealedProductId',
  'grader',
  'grade',
  'raw',
  'sort',
] as const satisfies readonly (keyof Filters)[];
const NUMBERS: readonly string[] = ['minPriceCents', 'maxPriceCents', 'minYear', 'maxYear'];

/**
 * What stands in the address. Somebody can have typed or cut it, so it is not checked here: the API says what it cannot
 * read, and the page shows that. Words that we do not know are passed over.
 */
export function readFilters(query: URLSearchParams): Filters {
  const found = NAMES.map((name) => {
    const text = query.get(name) || undefined;
    return [name, NUMBERS.includes(name) && /^\d+$/.test(text ?? '') ? Number(text) : text];
  });
  return Object.fromEntries(found.filter(([, value]) => value !== undefined)) as Filters; // see above
}

/** `path` with these filters. Always in the same order, so the same filters are the same address and the same request. */
export function addressWith(path: string, filters: Filters): string {
  const query = new URLSearchParams();
  for (const name of NAMES) {
    const value = filters[name];
    if (value !== undefined && value !== '') query.set(name, String(value));
  }
  const search = query.toString();
  return search === '' ? path : `${path}?${search}`;
}

/** How many of them only the sheet shows. The others have a button of their own that is on. */
export function countHidden({
  sport,
  priced,
  ships,
  minPriceCents,
  maxPriceCents,
  minYear,
  maxYear,
}: Filters): number {
  const groups = [sport, priced, ships, minPriceCents ?? maxPriceCents, minYear ?? maxYear];
  return groups.filter((one) => one !== undefined).length;
}

/** 38 cards, or 1,000+ cards. */
export function countText(
  { count, isMore }: { count: number; isMore: boolean },
  [one, many] = ['card', 'cards'],
): string {
  return `${count.toLocaleString('en-US')}${isMore ? '+' : ''} ${count === 1 && !isMore ? one : many}`;
}

export const NOTHING_FITS = 'No card fits. Try whole words, fewer words, or clear the filters.';
