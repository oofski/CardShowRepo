/**
 * How a seller is at a show. Everyone sees a booth that is claimed or confirmed.
 * invited: the show has named the seller, who has not agreed yet.
 * claimed: the seller says so, and the show has not confirmed it.
 * refused: the show says no.
 */
export const BOOTH_STATES = ['invited', 'claimed', 'confirmed', 'refused'] as const;
export type BoothState = (typeof BOOTH_STATES)[number];
