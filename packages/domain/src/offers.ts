/** booth: the buyer comes to the table and pays there. online: it is paid in the app and sent (M5). */
export const OFFER_CHANNELS = ['booth', 'online'] as const;
export type OfferChannel = (typeof OFFER_CHANNELS)[number];

/** A deal has two sides: a person, and a seller with everyone who works there. */
export const DEAL_SIDES = ['buyer', 'seller'] as const;
export type DealSide = (typeof DEAL_SIDES)[number];

export const OFFER_STATES = [
  'open',
  'accepted',
  'countered',
  'declined',
  'withdrawn',
  'expired',
] as const;
export type OfferState = (typeof OFFER_STATES)[number];
/** What can happen to an offer has the name of the state after it. */
export type OfferEvent = Exclude<OfferState, 'open'>;

/** Why an offer expired. Only "time" is about the clock. */
export const EXPIRED_BECAUSE = [
  'time',
  'other_accepted',
  'sold',
  'price_lowered',
  'item_changed',
  'unavailable',
] as const;
export type ExpiredBecause = (typeof EXPIRED_BECAUSE)[number];

/** Why a hold ended. */
export const RELEASE_REASONS = [
  'expired',
  'cancelled_by_buyer',
  'cancelled_by_seller',
  'sold',
  'sold_to_other',
  'payment_failed',
] as const;
export type ReleaseReason = (typeof RELEASE_REASONS)[number];

/** The state after an event, or undefined when it is not possible. Every state but open is final. */
export function offerAfter(state: OfferState, event: OfferEvent): OfferState | undefined {
  return state === 'open' ? event : undefined;
}

/** Whether a side may do this with an open offer. Only the system lets one expire. */
export function mayAnswer(event: Exclude<OfferEvent, 'expired'>, madeBy: DealSide, side: DealSide) {
  return event === 'withdrawn' ? side === madeBy : side !== madeBy;
}
