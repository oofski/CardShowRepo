import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { loadChanged } from '../../api/queries.ts';
import type { BidForSeller, Offer } from '../../api/schema.ts';
import { type Asked, useAnswer, useList } from '../../api/use-answer.ts';
import { usePayments, useShop } from '../../person.tsx';
import { run } from '../../run.ts';
import { type InGrade, isHolding, isSameSlab, type Mine, type Slab, toAskAbout } from './rules.ts';

/** So many bids are on the page. */
const BIDS = 5;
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
function useNews(offers: readonly Offer[], own: readonly InGrade[]): boolean {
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

export interface Waiting {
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

interface About {
  offers: Offers;
  /** The own copies in all grades, and those of the grade that the page is about. */
  own: readonly InGrade[];
  mine: readonly Mine[];
  slab: Slab;
  isBox: boolean;
}

const NONE: readonly Offer[] = [];

/** What others offer and bid for the own copies. */
export function useWaiting({ offers, own, mine, slab, isBox }: About): Waiting {
  const payments = usePayments();
  const sellerId = useShop()?.sellerId;
  const all = offers.all ?? NONE;
  const isOpen = useNews(all, own);
  const mayBid = payments && (isBox || slab !== null); // nobody can bid for a card without a grade
  const itemId = mayBid ? toAskAbout(mine)?.id : undefined;
  const isAsked = sellerId !== undefined && itemId !== undefined;
  const asked = useAnswer(
    'GET /v1/seller/bids',
    isAsked ? { query: { sellerId, itemId, limit: BIDS } } : 'skip',
  );
  const areBidsKnown = !isAsked || asked.error !== null || asked.data !== undefined;
  return {
    offers: all,
    bids: asked.data?.bids.filter((bid) => isSameSlab(bid.slab, slab)),
    bidCount: asked.data?.total ?? 0,
    isKnown: offers.isKnown && areBidsKnown && !isOpen,
    problem: offers.by.error
      ? { text: 'Your offers did not load.', by: offers.by }
      : asked.error
        ? { text: 'The bids for your card did not load.', by: asked }
        : undefined,
    reload: offers.by.reload,
  };
}
