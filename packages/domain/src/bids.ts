export const BID_STATES = ['open', 'accepted', 'withdrawn', 'expired'] as const;
export type BidState = (typeof BID_STATES)[number];
/** What can happen to a bid has the name of the state after it. */
export type BidEvent = Exclude<BidState, 'open'>;

/** The state after an event, or undefined when it is not possible. Every state but open is final. */
export function bidAfter(state: BidState, event: BidEvent): BidState | undefined {
  return state === 'open' ? event : undefined;
}

/** replaced: the bidder has made another one for the same thing. card_corrected: it is another card now. */
export const BID_ENDED = ['by_bidder', 'replaced', 'time', 'card_corrected', 'suspended'] as const;
export type BidEnded = (typeof BID_ENDED)[number];
