/**
 * How a seller is at a show. Everyone sees a booth that is claimed or confirmed.
 * invited: the seller has not agreed yet. The show has named them, or has moved to other days.
 * claimed: the seller says so, and the show has not confirmed it.
 * refused: the show says no.
 */
export const BOOTH_STATES = ['invited', 'claimed', 'confirmed', 'refused'] as const;
export type BoothState = (typeof BOOTH_STATES)[number];

/** What can happen to a booth. The first five are up to the seller, and the others to the show. */
export type BoothEvent =
  | 'claimed'
  | 'accepted'
  | 'claim_renewed'
  | 'table_claimed'
  | 'left'
  | 'invited'
  | 'confirmed'
  | 'refused'
  | 'table_assigned'
  | 'show_moved';

type Place = BoothState | 'none';

const AFTER: Record<BoothEvent, Partial<Record<Place, Place>>> = {
  claimed: { none: 'claimed' },
  accepted: { invited: 'confirmed' },
  // The show moved before it had confirmed the seller. It still has to.
  claim_renewed: { invited: 'claimed' },
  // The show has confirmed another table than this one.
  table_claimed: { claimed: 'claimed', confirmed: 'claimed' },
  left: { invited: 'none', claimed: 'none', confirmed: 'none' },
  // Also the way back after a refusal. The seller is asked, because maybe they never said yes.
  invited: { none: 'invited', refused: 'invited' },
  confirmed: { claimed: 'confirmed', confirmed: 'confirmed' },
  refused: { invited: 'refused', claimed: 'refused', confirmed: 'refused', refused: 'refused' },
  table_assigned: { invited: 'invited', claimed: 'claimed', confirmed: 'confirmed' },
  // The seller has agreed to the old days only.
  show_moved: { invited: 'invited', claimed: 'invited', confirmed: 'invited', refused: 'refused' },
};

/** The state after an event, or undefined when it is not possible. none = the seller is not at the show. */
export function boothAfter(state: Place, event: BoothEvent): Place | undefined {
  return AFTER[event][state];
}
