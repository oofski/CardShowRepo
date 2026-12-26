/** What a buyer can say. TRUST-3 has the first three. "check" is opened by the clock, for an admin. */
export const DISPUTE_REASONS = ['damaged', 'fake', 'wrong_item', 'not_received', 'check'] as const;
export type DisputeReason = (typeof DISPUTE_REASONS)[number];

/** Whom it waits for. return: the buyer has to send the card back. returning: it is on its way. */
export const DISPUTE_STATES = ['seller', 'admin', 'return', 'returning', 'closed'] as const;
export type DisputeState = (typeof DISPUTE_STATES)[number];

/** What the seller said. none: nothing in time. */
export const DISPUTE_ANSWERS = ['refund', 'return', 'contest', 'none'] as const;
export type DisputeAnswer = (typeof DISPUTE_ANSWERS)[number];

/** How it ended. */
export const DISPUTE_DECISIONS = [
  'refunded',
  'rejected',
  'withdrawn',
  'not_returned',
  'money_went_back',
] as const;
export type DisputeDecision = (typeof DISPUTE_DECISIONS)[number];

/** What moves a dispute without ending it. locked_out: the time is up, and one side is suspended (D29). */
export type DisputeEvent =
  | 'contested'
  | 'not_answered'
  | 'return_agreed'
  | 'return_sent'
  | 'locked_out';

const MOVES: Record<DisputeEvent, Partial<Record<DisputeState, DisputeState>>> = {
  contested: { seller: 'admin', returning: 'admin' },
  not_answered: { seller: 'admin' },
  return_agreed: { seller: 'return', admin: 'return' },
  return_sent: { return: 'returning' },
  locked_out: { return: 'admin', returning: 'admin' },
};
const ENDS: Record<DisputeDecision, readonly DisputeState[]> = {
  refunded: ['seller', 'admin', 'return', 'returning'],
  rejected: ['admin'],
  withdrawn: ['seller', 'admin', 'return'],
  not_returned: ['return'],
  money_went_back: ['seller', 'admin', 'return', 'returning'],
};

/** The state after an event, or undefined when it is not possible. */
export function disputeAfter(
  state: DisputeState,
  event: DisputeEvent | DisputeDecision,
): DisputeState | undefined {
  if (event in MOVES) return MOVES[event as DisputeEvent][state];
  return ENDS[event as DisputeDecision].includes(state) ? 'closed' : undefined;
}
