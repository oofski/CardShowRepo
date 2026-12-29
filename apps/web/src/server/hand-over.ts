import type { Answer, Input } from '../api/call.ts';
import type { FirstPage } from '../first-page.ts';
import type { Found } from './reader.ts';

const NOBODY = { handle: '', displayName: '' };

/**
 * What may go to the app inside of a page. That page can stay in a search engine or an archive for years, so it never says
 * who sells or bids. Only a collection says whose it is, because its owner shows it under that name.
 */
const CLEAN = {
  'GET /v1/listings': (list: Answer<'GET /v1/listings'>) => ({
    ...list,
    listings: list.listings.map((listing) => ({ ...listing, seller: NOBODY })),
  }),
  'GET /v1/cards/{cardId}/market': withoutBids,
  'GET /v1/boxes/{boxId}/market': withoutBids,
  'GET /v1/collections/{handle}': (collection: Answer<'GET /v1/collections/{handle}'>) =>
    collection,
  'GET /v1/shows': (list: Answer<'GET /v1/shows'>) => list,
  'GET /v1/shows/{showId}': (show: Answer<'GET /v1/shows/{showId}'>) => show,
};
type HandedRoute = keyof typeof CLEAN;

/** A bid that only lacks its name would look like one of somebody who wants none. The empty time says that all are missing. */
function withoutBids(market: Answer<'GET /v1/cards/{cardId}/market'>) {
  return {
    ...market,
    bidsShownAt: '',
    grades: market.grades.map((grade) => ({ ...grade, bids: { count: 0, highest: [] } })),
  };
}

type Handed = {
  [R in HandedRoute]: {
    route: R;
    input: Input<R>;
    found: Found<Answer<R>>;
    /** The app has to ask again at once, because something is missing here. */
    isOld?: boolean;
  };
}[HandedRoute];

const LISTS: readonly HandedRoute[] = [
  'GET /v1/collections/{handle}',
  'GET /v1/listings',
  'GET /v1/shows',
];

/** The page that somebody opens, for the app. What the API did not say in time is not in it, and the app asks. */
export function handOver(path: string, title: string, answers: readonly Handed[]): FirstPage {
  const now = Date.now();
  let age = 0;
  const handed: FirstPage['answers'] = [];
  for (const { route, input, found, isOld } of answers) {
    if (found.state !== 'found') continue;
    age = Math.max(age, now - found.askedAt);
    // `found` belongs to `route`, which TypeScript does not follow into a table.
    const clean = CLEAN[route] as (data: unknown) => unknown;
    handed.push({
      route,
      input,
      data: clean(found.data),
      ...(LISTS.includes(route) && { isList: true }),
      ...(isOld && { isOld: true }),
    });
  }
  return { path, title, madeAt: new Date(now).toUTCString(), age, answers: handed };
}
