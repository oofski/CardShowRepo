import type { SaleState } from './inventory.ts';

/** Where a deal is. The words are those of the item, and "cancelled": it ended before anyone had paid. */
export const DEAL_STATES = [
  'reserved',
  'sold',
  'shipped',
  'delivered',
  'disputed',
  'completed',
  'refunded',
  'cancelled',
] as const;
export type DealState = (typeof DEAL_STATES)[number];

/**
 * Where its money is. none: paid at a booth. failed: the buyer has a short time to pay in another way.
 * cancelling: nobody wants the payment any more, and the provider has not said yet that it is stopped.
 */
export const PAYMENT_STATES = [
  'none',
  'processing',
  'failed',
  'cancelling',
  'cancelled',
  'paid',
  'payout_pending',
  'paid_out',
  'refund_pending',
  'refunded',
] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** Why a sale did not come to a good end. */
export const ENDED_BECAUSE = [
  'payment_failed',
  'cancelled_by_buyer',
  'cancelled_by_seller',
  'sold_at_booth',
  'not_shipped',
  'dispute',
  'money_went_back',
] as const;
export type EndedBecause = (typeof ENDED_BECAUSE)[number];

/** declined: another card can help. confirm: the bank wants to ask the buyer. */
export const PAYMENT_PROBLEMS = ['declined', 'confirm'] as const;
export type PaymentProblem = (typeof PAYMENT_PROBLEMS)[number];

/** Each time that money moves at the provider. */
export const MONEY_MOVES = ['charge', 'refund', 'transfer', 'reversal'] as const;
export type MoneyMove = (typeof MONEY_MOVES)[number];
/**
 * sending: we have asked, or are about to. From then on only the provider can say how it ended, because its
 * answer can get lost.
 */
export const MONEY_STATES = ['waiting', 'sending', 'done', 'cancelled', 'failed'] as const;

/** Both together. A sale can never be refunded and paid out at the same time. */
export interface SaleStates {
  state: DealState;
  paymentState: PaymentState;
}

interface Step extends SaleStates {
  /** undefined = the item stays as it is. */
  item?: SaleState;
}

const OPEN = ['reserved'] as const;
const PAID = ['sold', 'shipped', 'delivered', 'disputed', 'completed'] as const;
const step = (state: DealState, paymentState: PaymentState, item: SaleState): Step => ({
  state,
  paymentState,
  item,
});

/** Steps that begin in a state of the deal. The money follows. */
const OF_DEAL = {
  // Money
  paid: from(OPEN, step('sold', 'paid', 'sold')),
  given_up: from(OPEN, step('cancelled', 'cancelled', 'available')),
  // Someone ends it. Before shipping the seller still has the card.
  cancelled_by_buyer: from(OPEN, step('cancelled', 'cancelling', 'available')),
  cancelled_by_seller: {
    ...from(OPEN, step('cancelled', 'cancelling', 'available')),
    sold: step('refunded', 'refund_pending', 'available'),
  },
  sold_at_booth: {
    ...from(OPEN, step('cancelled', 'cancelling', 'completed')),
    sold: step('refunded', 'refund_pending', 'completed'),
  },
  not_shipped: { sold: step('refunded', 'refund_pending', 'available') },
  // The way of the card
  shipped: { sold: step('shipped', 'paid', 'shipped') },
  delivered: { shipped: step('delivered', 'paid', 'delivered') },
  dispute_opened: from(['shipped', 'delivered'], step('disputed', 'paid', 'disputed')),
  inspection_over: { delivered: step('completed', 'payout_pending', 'completed') },
  dispute_rejected: { disputed: step('completed', 'payout_pending', 'completed') },
  dispute_refunded: { disputed: step('refunded', 'refund_pending', 'refunded') },
  // The bank of the buyer took it, or someone refunded it by hand at the provider.
  money_went_back: {
    ...from(PAID, step('refunded', 'refunded', 'refunded')),
    sold: step('refunded', 'refunded', 'available'),
  },
} satisfies Record<string, Partial<Record<DealState, Step>>>;

/** Steps of the money alone. The deal is over or goes on as it was. */
const OF_MONEY = {
  not_paid: { processing: 'failed' },
  nothing_taken: { cancelling: 'cancelled' },
  // It was paid at the last moment, although nobody wanted it any more.
  was_taken: { cancelling: 'refund_pending', cancelled: 'refund_pending' },
  money_went_back: { refund_pending: 'refunded' },
  refund_done: { refund_pending: 'refunded' },
  refund_failed: { refunded: 'refund_pending' },
  transferred: { payout_pending: 'paid_out' },
} satisfies Record<string, Partial<Record<PaymentState, PaymentState>>>;

export type SaleChange = keyof typeof OF_DEAL | keyof typeof OF_MONEY;
export const SALE_CHANGES = [
  ...new Set([...Object.keys(OF_DEAL), ...Object.keys(OF_MONEY)]),
] as SaleChange[]; // the type of Object.keys is wider than the object

/** The states after an event, or undefined when it is not possible (AGENTS.md section 6, D28). */
export function saleAfter(
  { state, paymentState }: SaleStates,
  change: SaleChange,
): Step | undefined {
  const deals: Partial<Record<SaleChange, Partial<Record<DealState, Step>>>> = OF_DEAL;
  const money: Partial<Record<SaleChange, Partial<Record<PaymentState, PaymentState>>>> = OF_MONEY;
  if (paymentState === 'none') return undefined; // a booth sale is final
  const deal = deals[change]?.[state];
  if (deal !== undefined) return deal;
  const next = money[change]?.[paymentState];
  return next === undefined ? undefined : { state, paymentState: next };
}

function from<From extends DealState>(states: readonly From[], to: Step): Record<From, Step> {
  return Object.fromEntries(states.map((state) => [state, to])) as Record<From, Step>; // one for each
}

/** Whether a deal still needs someone, so that it has a time when the clock ends the wait. */
export const isRunning = (state: DealState): boolean =>
  !['completed', 'refunded', 'cancelled'].includes(state);
