import type { BidForSeller, Offer } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { usePayments, useShop } from '../../person.tsx';
import { type Offers, useNews } from '../deals/shop-offers.ts';
import { type InGrade, isSameSlab, type Mine, type Slab, toAskAbout } from './rules.ts';

/** So many bids are on the page. */
const BIDS = 5;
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
