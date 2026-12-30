import type { Offer, Sale } from '../../api/schema.ts';
import { channelOf } from '../../text/states.ts';

/** How far a deal is. The list and the page of a deal both have it from here, so they never say two things. */
export interface DealSteps {
  /** Such as Sent, Accepted, Sold at the booth. */
  steps: readonly string[];
  /** How many of them are done, at least one. */
  done: number;
}

const ONLINE = ['Sent', 'Accepted', 'Paid', 'Shipped', 'Complete'];
const AT_THE_BOOTH = ['Sent', 'Accepted', 'Sold at the booth'];
const ONLY_SHOWN = ['Sent', 'Accepted', 'Done'];

/** At a table a sale is complete at once, and that is the last step there. The others came to nothing. */
const SALE_DONE: Partial<Record<Sale['state'], number>> = {
  reserved: 2,
  sold: 3,
  shipped: 4,
  delivered: 4,
  disputed: 4,
  completed: 5,
};

/** Its owner has said that the buyer has the card, which was only shown. */
export const isHandedOver = ({ inCollection, hold }: Offer): boolean =>
  inCollection && hold?.endedBecause === 'sold';

/**
 * undefined = it came to nothing, and there is no next step.
 *
 * @param hasNoPayments nobody can pay online now. An open offer from before can only end, and no page speaks of paying.
 */
export function stepsOfOffer(offer: Offer, hasNoPayments = false): DealSteps | undefined {
  const { status, inCollection } = offer;
  const channel = channelOf(offer);
  if (hasNoPayments && status === 'open' && channel === 'online') return undefined;
  const steps = channel === 'online' ? ONLINE : inCollection ? ONLY_SHOWN : AT_THE_BOOTH;
  return withSteps(steps, doneOf(offer));
}
function doneOf(offer: Offer): number {
  const { status, hold, sale } = offer;
  if (sale !== null) return SALE_DONE[sale.state] ?? 0;
  if (isHandedOver(offer)) return 3;
  if (status === 'open') return 1;
  return hold?.isActive ? 2 : 0;
}

export function stepsOfSale({
  channel,
  state,
  offerId,
}: Pick<Sale, 'channel' | 'state' | 'offerId'>): DealSteps | undefined {
  const steps = channel === 'online' ? ONLINE : AT_THE_BOOTH;
  // The seller has typed it in, so nobody has sent or accepted anything before.
  return withSteps(offerId === null ? steps.slice(-1) : steps, SALE_DONE[state] ?? 0);
}

const withSteps = (steps: readonly string[], done: number): DealSteps | undefined =>
  done === 0 ? undefined : { steps, done: Math.min(done, steps.length) };
