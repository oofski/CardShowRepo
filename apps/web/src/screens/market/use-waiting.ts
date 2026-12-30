import { useEffect } from 'react';

import type { BidForSeller, Offer } from '../../api/schema.ts';
import { type Asked, useAnswer, useList } from '../../api/use-answer.ts';
import { usePayments, useShop } from '../../person.tsx';
import { isSameSlab, type Mine, type Slab } from './rules.ts';

/** So many bids are on the page. */
const BIDS = 5;
/** An offer at a booth ends after half an hour. The bell does not tell of a second one for the same card. */
const LOOK_EVERY_MS = 30_000;

export interface Waiting {
  /** Open ones and those that hold a card, for everything that the shop has. */
  offers: readonly Offer[];
  /** For the own copies, the highest first. Undefined while nobody can bid, or somebody has no copy. */
  bids: readonly BidForSeller[] | undefined;
  /** All of them, also those that are not in `bids`. */
  bidCount: number;
  /** Nothing about the own copies is still on its way. */
  isKnown: boolean;
  /** What did not come, and what to say about that. */
  problem: { text: string; by: Asked<unknown> } | undefined;
  /** For the moment when an offer ends. */
  reload: () => void;
}

/** What others offer for the own copies. Whoever has none asks for nothing. */
export function useWaiting(mine: readonly Mine[], slab: Slab, isBox: boolean): Waiting {
  const payments = usePayments();
  const sellerId = useShop()?.sellerId;
  const isAsked = sellerId !== undefined && mine.length > 0;
  const deals = useList(
    'GET /v1/deals',
    isAsked ? { query: { tab: 'pending', as: 'seller', sellerId, limit: 100 } } : 'skip',
    { every: LOOK_EVERY_MS },
  );
  const { hasMore, isLoadingMore, isMoreMissing, loadMore } = deals;
  // One for this card can stand behind a hundred others.
  useEffect(() => {
    if (hasMore && !isLoadingMore && !isMoreMissing) loadMore();
  }, [hasMore, isLoadingMore, isMoreMissing, loadMore]);

  // The API gives the bids for one own copy. A bid is refused for one that costs less, so the dearest one says most.
  const free = mine.filter(({ isForSale, isOnHold }) => isForSale && !isOnHold);
  const dearest = free.find(({ priceCents }) => priceCents === null) ?? free.at(-1) ?? mine[0];
  const mayBid = payments && (isBox || slab !== null); // nobody can bid for a card without a grade
  const asked = useAnswer(
    'GET /v1/seller/bids',
    isAsked && mayBid && dearest
      ? { query: { sellerId, itemId: dearest.id, limit: BIDS } }
      : 'skip',
  );
  const bids = asked.data?.bids.filter((bid) => isSameSlab(bid.slab, slab));
  const areDealsKnown = !isAsked || deals.error !== null || (deals.data !== undefined && !hasMore);
  const areBidsKnown = !isAsked || !mayBid || asked.error !== null || asked.data !== undefined;
  return {
    offers: deals.data?.flatMap((page) => page.deals) ?? [],
    bids,
    bidCount: asked.data?.total ?? 0,
    isKnown: areDealsKnown && areBidsKnown,
    problem: deals.error
      ? { text: 'Your offers did not load.', by: deals }
      : asked.error
        ? { text: 'The bids for your card did not load.', by: asked }
        : undefined,
    reload: deals.reload,
  };
}
