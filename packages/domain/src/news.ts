import type { DealSide, ReleaseReason } from './offers.ts';
import type { SaleChange } from './sales.ts';

export const NEWS_KINDS = [
  'offer_received',
  'offer_countered',
  'offer_accepted',
  'offer_declined',
  'offer_ended',
  'hold_ended',
  'bid_received',
  'bid_accepted',
  'bid_ended',
  'sale_paid',
  'payment_failed',
  'sale_cancelled',
  'sale_shipped',
  'sale_delivered',
  'sale_completed',
  'sale_refunded',
  'dispute',
  'message_received',
  'want_offered',
  'item_cheaper',
  'item_for_sale',
  'seller_listed',
  'show_changed',
  'booth_changed',
  'staff_invited',
  'notice',
  'team_joined',
] as const;
export type NewsKind = (typeof NEWS_KINDS)[number];

/** What an app opens when someone taps on news. */
export const NEWS_TARGETS = [
  'offer',
  'sale',
  'thread',
  'listing',
  'want_matches',
  'seller',
  'show',
  'booth',
  'invites',
  'seller_bids',
  'bids',
  'notice',
] as const;
export type NewsTarget = (typeof NEWS_TARGETS)[number];

interface NewsRule {
  opens: NewsTarget;
  /** never: only in the app. alert: at most once a day for the same thing. soon: every time, a little apart. */
  outside: 'never' | 'alert' | 'soon';
  /**
   * The same in the app and on a phone that is locked. So it never has a card, an amount, a name or a reason.
   */
  text: (count: number, side: DealSide | null) => string;
}
const always = (text: string) => () => text;
const counted = (one: string, many: (count: number) => string) => (count: number) =>
  count === 1 ? one : many(count);

export const NEWS: Readonly<Record<NewsKind, NewsRule>> = {
  offer_received: {
    opens: 'offer',
    outside: 'soon',
    text: counted('You have a new offer', (count) => `${count} new offers`),
  },
  offer_countered: {
    opens: 'offer',
    outside: 'soon',
    text: always('There is an answer to an offer'),
  },
  offer_accepted: { opens: 'offer', outside: 'soon', text: always('An offer was accepted') },
  offer_declined: { opens: 'offer', outside: 'soon', text: always('An offer was declined') },
  offer_ended: { opens: 'offer', outside: 'never', text: always('An offer is over') },
  hold_ended: { opens: 'offer', outside: 'soon', text: always('A hold is over') },
  bid_received: {
    opens: 'seller_bids',
    outside: 'alert',
    text: always('There are bids for cards that you have'),
  },
  bid_accepted: { opens: 'offer', outside: 'soon', text: always('Your bid was accepted') },
  bid_ended: { opens: 'bids', outside: 'never', text: always('A bid is over') },
  sale_paid: {
    opens: 'sale',
    outside: 'soon',
    text: (_count, side) =>
      side === 'seller' ? 'A sale is paid. Send it now' : 'A purchase is paid',
  },
  payment_failed: { opens: 'sale', outside: 'soon', text: always('A purchase needs you') },
  sale_cancelled: { opens: 'sale', outside: 'soon', text: always('A sale was cancelled') },
  sale_shipped: { opens: 'sale', outside: 'soon', text: always('A card is on its way to you') },
  sale_delivered: { opens: 'sale', outside: 'soon', text: always('A card has arrived') },
  sale_completed: { opens: 'sale', outside: 'never', text: always('A sale is complete') },
  sale_refunded: { opens: 'sale', outside: 'soon', text: always('There is news about a refund') },
  dispute: {
    opens: 'sale',
    outside: 'soon',
    text: always('There is news about a problem with a sale'),
  },
  message_received: {
    opens: 'thread',
    outside: 'soon',
    text: counted('You have a new message', (count) => `${count} new messages`),
  },
  want_offered: {
    opens: 'want_matches',
    outside: 'alert',
    text: counted(
      'We found a card on your want list', // it can be a teaser
      (count) => `We found ${count} cards on your want list`,
    ),
  },
  item_cheaper: {
    opens: 'listing',
    outside: 'alert',
    text: always('A card that you follow has a new price'), // the first one, or a lower one
  },
  item_for_sale: {
    opens: 'listing',
    outside: 'alert',
    text: always('A card that you follow is for sale now'),
  },
  seller_listed: {
    opens: 'seller',
    outside: 'never',
    text: always('A seller that you follow has new cards'),
  },
  show_changed: {
    opens: 'show',
    outside: 'alert',
    text: always('A show that you follow has changed'),
  },
  booth_changed: {
    opens: 'booth',
    outside: 'soon',
    text: always('There is news about your booth'),
  },
  staff_invited: { opens: 'invites', outside: 'soon', text: always('You are invited to a team') },
  notice: { opens: 'notice', outside: 'soon', text: always('There is a message from us') },
  // Only for those who are on our team themselves. In the app it says who it is, see listNews().
  team_joined: { opens: 'notice', outside: 'never', text: always('Somebody new is on your team') },
};

/** One want is better opened itself. */
export function newsTarget(kind: NewsKind, count: number): NewsTarget {
  return kind === 'want_offered' && count === 1 ? 'listing' : NEWS[kind].opens;
}

/**
 * What each step of a sale tells, and whom. "both" is without the side that has done it. null = nothing that
 * someone has to know. A new step does not compile before it has an entry.
 */
export const SALE_NEWS: Readonly<
  Record<SaleChange, { kind: NewsKind; to: 'both' | 'buyer' } | null>
> = {
  paid: { kind: 'sale_paid', to: 'both' },
  not_paid: { kind: 'payment_failed', to: 'buyer' },
  given_up: { kind: 'sale_cancelled', to: 'both' },
  cancelled_by_buyer: { kind: 'sale_cancelled', to: 'both' },
  cancelled_by_seller: { kind: 'sale_cancelled', to: 'both' },
  sold_at_booth: { kind: 'sale_cancelled', to: 'both' },
  not_shipped: { kind: 'sale_cancelled', to: 'both' },
  shipped: { kind: 'sale_shipped', to: 'buyer' },
  delivered: { kind: 'sale_delivered', to: 'both' },
  dispute_opened: { kind: 'dispute', to: 'both' },
  dispute_rejected: { kind: 'dispute', to: 'both' },
  dispute_refunded: { kind: 'dispute', to: 'both' },
  inspection_over: { kind: 'sale_completed', to: 'both' },
  refund_done: { kind: 'sale_refunded', to: 'buyer' },
  money_went_back: { kind: 'sale_refunded', to: 'both' },
  // Between us and the provider. A refund that failed is for a person of ours to settle.
  nothing_taken: null,
  was_taken: null,
  refund_failed: null,
  transferred: null,
};

/**
 * Whom the end of a hold at a booth is news for. Whoever has ended it knows, and so does whoever has bought the
 * item. The hold of an online sale is part of the sale, which tells it.
 */
export const HOLD_NEWS: Readonly<Record<ReleaseReason, readonly DealSide[]>> = {
  expired: ['buyer', 'seller'],
  cancelled_by_buyer: ['seller'],
  cancelled_by_seller: ['buyer'],
  sold_to_other: ['buyer'],
  sold: [],
  payment_failed: [],
};

export type News = {
  kind: NewsKind;
  /** Unread news of one kind about one thing is one row. The writer has locked it, or only one job writes. */
  groupId: string;
  /** What it opens. */
  refId: string;
  count?: number;
  /** Who has done it. null = the clock, a job or an admin, who are on no side. */
  by: string | null;
} & (
  | { to: 'person'; userId: string }
  | {
      to: 'seller';
      sellerId: string;
      /**
       * The buyer of this deal, or who has bid. Whoever joined the staff later stays the buyer, and is told as
       * that. Their colleagues are told too: from the silence they would learn who it was.
       */
      butNot?: string | null;
    }
);

/** News for these sides of a deal. addressNews() leaves out the one that has done it. */
export const dealNews = (
  about: Pick<News, 'kind' | 'groupId' | 'refId' | 'by'>,
  sides: readonly DealSide[],
  /** Of a sale at a booth nobody has to know the buyer. */
  { sellerId, buyerId }: { sellerId: string; buyerId: string | null },
): News[] =>
  sides.flatMap((side): News[] => {
    if (side === 'seller') return [{ ...about, to: 'seller', sellerId, butNot: buyerId }];
    return buyerId === null ? [] : [{ ...about, to: 'person', userId: buyerId }];
  });

/**
 * On which side of a deal someone reads news, or null when it is about no deal. Whoever works for a seller is
 * told for the seller.
 */
export function newsSide(kind: NewsKind, sellerId: string | null): DealSide | null {
  if (sellerId !== null) return 'seller';
  return ['offer', 'sale', 'thread', 'bids'].includes(NEWS[kind].opens) ? 'buyer' : null;
}

export interface NewsRow {
  userId: string;
  kind: NewsKind;
  /** For whom they work in this matter. null = it is about themselves. */
  sellerId: string | null;
  groupId: string;
  refId: string;
  count: number;
}

type Members = ReadonlyMap<string, readonly { userId: string }[]>;

/**
 * Whom to tell. The side that has done it is not told, all of it: the colleagues see it in the deals. One row
 * for each person, kind and group, in one order, so that two writers never wait for each other in a circle.
 */
export function addressNews(news: readonly News[], membersOf: Members): NewsRow[] {
  const rows = new Map<string, NewsRow>();
  for (const one of news) {
    const { kind, groupId, refId, count = 1 } = one;
    for (const userId of readersOf(one, membersOf)) {
      const key = [kind, userId, groupId].join();
      const sellerId = one.to === 'person' ? null : one.sellerId;
      const before = rows.get(key)?.count ?? 0;
      rows.set(key, { userId, kind, sellerId, groupId, refId, count: before + count });
    }
  }
  return [...rows].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}

function readersOf(news: News, membersOf: Members): string[] {
  if (news.to === 'person') return news.userId === news.by ? [] : [news.userId];
  const { by, butNot = null } = news;
  const members = membersOf.get(news.sellerId) ?? [];
  const isOwn = by !== null && by !== butNot && members.some(({ userId }) => userId === by);
  if (isOwn) return [];
  return members.map(({ userId }) => userId).filter((userId) => userId !== butNot);
}
