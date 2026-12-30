import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { loadChanged } from '../../api/queries.ts';
import type { Offer } from '../../api/schema.ts';
import { type Asked, useList } from '../../api/use-answer.ts';
import { run } from '../../run.ts';
import { isHolding } from './turns.ts';

// What others offer to a shop, for its Home and for the page of one card.

/** An offer at a booth ends after half an hour. The bell does not tell of a second one for the same card. */
const LOOK_EVERY_MS = 30_000;

export interface Offers {
  /** Open ones and those that hold a card, for everything that the shop has. Undefined while nobody knows them. */
  all: readonly Offer[] | undefined;
  /** Milliseconds since 1970, by the clock of this phone. */
  at: number;
  /** Nothing is still on its way. Also when they did not come. */
  isKnown: boolean;
  by: Asked<unknown>;
}

/** What others offer to this shop. Without one it asks for nothing. */
export function useOffers(sellerId: string | undefined): Offers {
  const deals = useList(
    'GET /v1/deals',
    sellerId === undefined
      ? 'skip'
      : { query: { tab: 'pending', as: 'seller', sellerId, limit: 100 } },
    { every: LOOK_EVERY_MS, isFresh: true },
  );
  const { data, error, loadedAt, hasMore, isLoadingMore, isMoreMissing, loadMore } = deals;
  // One for this card can stand behind a hundred others.
  useEffect(() => {
    if (hasMore && !isLoadingMore && !isMoreMissing) loadMore();
  }, [hasMore, isLoadingMore, isMoreMissing, loadMore]);
  const all = useMemo(() => data?.flatMap((page) => page.deals), [data]);
  const isKnown = sellerId === undefined || error !== null || (data !== undefined && !hasMore);
  return { all, at: loadedAt, isKnown, by: deals };
}

/** All that shows the own cards, but the offers. */
const THE_REST = ABOUT_ITEMS.filter((route) => route !== 'GET /v1/deals');

/**
 * An offer for an own card that is gone, or holds the card now, says that something has happened to it: it was sold at the
 * booth, for example, or is free again. So the rest of the page is loaded again. Gives true while the page does not know
 * what has become of a card that was on hold.
 */
export function useNews(offers: readonly Offer[], own: readonly { id: string }[]): boolean {
  const queries = useQueryClient();
  const [isOpen, setOpen] = useState(false);
  const before = useRef<readonly Offer[]>([]);
  useEffect(() => {
    // A counteroffer takes the place of what it answers, and changes nothing about the card.
    const isThere = (old: Offer) =>
      offers.some(
        (one) =>
          (one.id === old.id || one.parentOfferId === old.id) && isHolding(one) === isHolding(old),
      );
    const gone = before.current.filter((old) => !isThere(old));
    before.current = offers.filter(({ itemId }) => own.some(({ id }) => id === itemId));
    if (gone.length === 0) return;
    if (gone.some(isHolding)) setOpen(true);
    run(async () => {
      await loadChanged(queries, THE_REST);
      setOpen(false);
    });
  }, [offers, own, queries]);
  return isOpen;
}
