import type { VerificationLevel } from './verification.ts';

/** Who can see an item. "Published" means everything except private (AGENTS.md section 6). */
export const VISIBILITIES = ['private', 'teaser', 'next_show', 'live'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const SALE_STATES = [
  'available',
  'reserved',
  'sold',
  'shipped',
  'delivered',
  'completed',
  'disputed',
  'refunded',
] as const;
export type SaleState = (typeof SALE_STATES)[number];

/** What happens to an item that is for sale. After an online payment it follows its sale, see sales.ts. */
export type SaleEvent = 'offer_accepted' | 'hold_ended' | 'sold_at_booth' | 'handed_over';

const AFTER: Record<SaleEvent, Partial<Record<SaleState, SaleState>>> = {
  offer_accepted: { available: 'reserved' },
  hold_ended: { reserved: 'available' },
  // Also when it is held for someone: the card has left the table (AGENTS.md section 6).
  sold_at_booth: { available: 'completed', reserved: 'completed' },
  // A card that was only shown in a collection. Its owner says so once the two have settled it between them (D57), which
  // can take longer than it was held.
  handed_over: { available: 'completed', reserved: 'completed' },
};

/** The state after an event, or undefined when it is not possible. */
export function saleStateAfter(state: SaleState, event: SaleEvent): SaleState | undefined {
  return AFTER[event][state];
}

export interface ListingFacts {
  saleState: SaleState;
  /** An admin has taken it down, or another item with the same certificate. */
  isRemoved: boolean;
  /** We know which card or sealed box it is. A scanned slab can be saved before that. */
  isIdentified: boolean;
  /** The seller sells it online too, and not only at the booth. */
  ships: boolean;
  hasFrontPhoto: boolean;
  /** The level of the owner of the seller account, also when staff make the change. */
  sellerLevel: VerificationLevel;
  /** People can pay online. */
  paymentsOn: boolean;
}

export type ListingDenial =
  | 'removed'
  | 'not_available'
  | 'not_identified'
  | 'payments_off'
  | 'photo_required'
  | 'payouts_required';

/** Why the seller cannot change the visibility of an item, or undefined when they can. */
export function visibilityDenial(item: ListingFacts, to: Visibility): ListingDenial | undefined {
  return item.saleState === 'available' ? listingDenial(item, to) : 'not_available';
}

/** What an item lacks for a visibility. Also check it when something else about a listed item changes. */
export function listingDenial(
  item: Omit<ListingFacts, 'saleState'>,
  visibility: Visibility,
): ListingDenial | undefined {
  if (visibility === 'private') return undefined;
  if (item.isRemoved) return 'removed';
  if (!item.isIdentified) return 'not_identified';
  const sellsOnline = visibility === 'live' && item.ships;
  // First, because neither a photo nor the check of the seller would help.
  if (sellsOnline && !item.paymentsOn) return 'payments_off';
  if (sellsOnline && !item.hasFrontPhoto) return 'photo_required'; // LIST-5
  if (sellsOnline && item.sellerLevel < 2) return 'payouts_required'; // TRUST-2
  return undefined;
}

/** The plan limit counts published items that can still be sold. A sold item no longer takes a place. */
export const COUNTED_SALE_STATES = ['available', 'reserved'] as const satisfies SaleState[];

/** @param limit null = unlimited */
export function publicationsLeft(limit: number | null, published: number): number {
  return limit === null ? Infinity : Math.max(0, limit - published);
}
