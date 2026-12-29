import type { Answer } from '../api/call.ts';

type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Show = Answer<'GET /v1/shows'>['shows'][number];

/** Enough to find some of several sellers. */
export const CARDS_ASKED = 48;
const CARDS_SHOWN = 8;
const EACH_SELLER = 2;
const SHOWS_SHOWN = 2;

/**
 * In the order of the API, those at a table that the show has confirmed first. No seller fills the page while others have
 * cards. Sealed boxes are only in the search: the website is about cards.
 */
export function cardsForHome(listings: readonly Listing[]): Listing[] {
  const good = listings.filter(
    ({ price, photo, isOnHold, sealedProduct }) =>
      price.state === 'amount' && photo !== null && !isOnHold && sealedProduct === null,
  );
  const isSure = ({ booths }: Listing) => booths.some(({ isConfirmed }) => isConfirmed);
  const inOrder = [...good.filter(isSure), ...good.filter((one) => !isSure(one))];
  const count = new Map<string, number>();
  const [first, rest]: [Listing[], Listing[]] = [[], []];
  for (const one of inOrder) {
    const before = count.get(one.seller.handle) ?? 0;
    count.set(one.seller.handle, before + 1);
    (before < EACH_SELLER ? first : rest).push(one);
  }
  return [...first, ...rest].slice(0, CARDS_SHOWN);
}

/** Those that are on now, or else the next one. */
export function showsForHome(shows: readonly Show[]): Show[] {
  const good = shows.filter(({ isCancelled, isOver }) => !isCancelled && !isOver);
  const on = good.filter(({ isOn }) => isOn);
  return on.length > 0 ? on.slice(0, SHOWS_SHOWN) : good.slice(0, 1);
}
