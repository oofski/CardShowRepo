// Translates what Stripe says into our words. A word that we do not know never counts as good news.
import { PAID_PLANS } from '@app/domain';
import type Stripe from 'stripe';

import type {
  Chargeback,
  Checkout,
  Payment,
  ProviderSubscription,
  Refund,
  SavedCard,
  SellerAccountState,
  Transfer,
} from './payments.ts';
import { unavailable } from './stripe-client.ts';

const unexpected = (word: string | null) => unavailable('UnexpectedAnswer', word ?? 'null');

/** Stripe gives an id, or the whole object when we ask for it. */
export function idOf(value: string | { id: string }): string {
  return typeof value === 'string' ? value : value.id;
}

const fromSeconds = (seconds: number) => new Date(seconds * 1_000);

/** Set on a payment when its card is gone. Stripe itself does not note such a try. */
export const CARD_GONE = 'card_gone';

/** Needs `latest_charge` as an object. */
export function toPayment(intent: Stripe.PaymentIntent): Payment {
  const status = toPaymentStatus(intent);
  const charge = intent.latest_charge;
  if (typeof charge === 'string') throw unexpected('latest_charge');
  if (status === 'paid' && charge === null) throw unexpected('latest_charge');
  return {
    ref: intent.id,
    saleId: intent.metadata['sale_id'] ?? null,
    amountCents: intent.amount,
    paidCents: intent.amount_received,
    refundedCents: charge?.amount_refunded ?? 0,
    // A card that was refused leaves a charge as well, but there is no money in it.
    chargeRef: status === 'paid' ? (charge?.id ?? null) : null,
    status,
    clientSecret: CAN_BE_PAID.has(status) ? intent.client_secret : null,
  };
}

const CAN_BE_PAID = new Set<Payment['status']>(['unconfirmed', 'declined', 'confirm']);

function toPaymentStatus(intent: Stripe.PaymentIntent): Payment['status'] {
  switch (intent.status) {
    case 'succeeded':
      return 'paid';
    case 'processing':
      return 'pending';
    case 'canceled':
      return 'cancelled';
    case 'requires_action':
      return 'confirm';
    case 'requires_confirmation':
      return 'unconfirmed';
    case 'requires_payment_method': {
      // The same word before the first try and after a refusal.
      const refusal = intent.last_payment_error;
      if (refusal) return refusal.code === 'authentication_required' ? 'confirm' : 'declined';
      // Any later change of the payment clears the refusal, but the charge stays.
      const wasTried = intent.latest_charge !== null || CARD_GONE in intent.metadata;
      return wasTried ? 'declined' : 'unconfirmed';
    }
    case 'requires_capture': // only after a request that we never send
    default:
      throw unexpected(intent.status);
  }
}

export function toRefund(refund: Stripe.Refund, paymentRef: string): Refund {
  // Money counts as given back only when Stripe says so. A word that we do not know has to wait too.
  const status = REFUND_STATUS.get(refund.status) ?? 'pending';
  return { ref: refund.id, paymentRef, status };
}

const REFUND_STATUS = new Map<string | null, Refund['status']>([
  ['succeeded', 'done'],
  ['pending', 'pending'],
  ['requires_action', 'pending'],
  ['failed', 'failed'],
  ['canceled', 'failed'],
]);

/**
 * How far all the money of a payment has gone back. Someone can have given back a part by hand, so its refunds
 * only count together. undefined = something is left, and nobody has tried to give that back.
 * Needs `charge` as an object.
 */
export function toWholeRefund(
  newestFirst: Stripe.Refund[],
  paymentRef: string,
): Refund | undefined {
  const charge = newestFirst[0]?.charge;
  if (charge === undefined) return undefined;
  if (charge === null || typeof charge === 'string') throw unexpected('charge');
  const statusOf = (refund: Stripe.Refund) => toRefund(refund, paymentRef).status;
  const working = newestFirst.filter((refund) => statusOf(refund) !== 'failed');
  const left = working.reduce((rest, { amount }) => rest - amount, charge.amount);
  const found =
    left > 0
      ? // Ours is for all that is left. A smaller one that failed was a part by hand.
        newestFirst.find((refund) => statusOf(refund) === 'failed' && refund.amount >= left)
      : (working.find((refund) => statusOf(refund) === 'pending') ?? working[0]);
  return found && toRefund(found, paymentRef);
}

export function toTransfer(transfer: Stripe.Transfer): Transfer {
  return {
    ref: transfer.id,
    amountCents: transfer.amount,
    takenBackCents: transfer.amount_reversed,
  };
}

/** Stripe calls it a dispute. Ours are something else. */
export function toChargeback(dispute: Stripe.Dispute): Chargeback {
  const status = CHARGEBACK_STATUS.get(dispute.status);
  const { due_by: dueBy } = dispute.evidence_details;
  const canAnswer = dispute.status.endsWith('needs_response');
  return {
    ref: dispute.id,
    paymentRef: dispute.payment_intent === null ? null : idOf(dispute.payment_intent),
    status: status ?? 'open',
    isKnown: status !== undefined,
    isRefundable: dispute.is_charge_refundable,
    amountCents: dispute.amount,
    reason: dispute.reason,
    respondBy: canAnswer && dueBy ? fromSeconds(dueBy) : null, // 0 = the bank takes no answer
  };
}

/** Not "prevented": what it does with the money is not confirmed, so a person has to look. */
const CHARGEBACK_STATUS = new Map<string, Chargeback['status']>([
  ['warning_needs_response', 'open'],
  ['warning_under_review', 'open'],
  ['needs_response', 'open'],
  ['under_review', 'open'],
  ['appeal_needs_response', 'open'],
  ['appeal_under_review', 'open'],
  ['won', 'won'],
  ['warning_closed', 'won'],
  ['lost', 'lost'],
]);

/** Needs the recipient configuration and the requirements. */
export function toSellerAccountState(account: Stripe.V2.Core.Account): SellerAccountState {
  const balance = account.configuration?.recipient?.capabilities?.stripe_balance;
  const capabilities = [balance?.stripe_transfers, balance?.payouts];
  const statuses = capabilities.map((capability) => capability?.status);
  const details = capabilities.flatMap((capability) => capability?.status_details ?? []);
  const isOver =
    account.closed === true || statuses.some((s) => s === 'rejected' || s === 'unsupported');
  const enabled = !isOver && statuses.every((status) => status === 'active');

  if (isOver) return { enabled, need: 'support' };
  // Something can be asked for while payouts still work. After its deadline they stop.
  const isAsked = account.requirements?.entries?.some(
    ({ awaiting_action_from: from, minimum_deadline: deadline }) =>
      from === 'user' && deadline.status !== 'eventually_due',
  );
  if (isAsked || details.some(({ resolution }) => resolution === 'provide_info')) {
    return { enabled, need: 'details' };
  }
  if (enabled) return { enabled, need: null };
  const isChecking =
    statuses.includes('pending') ||
    details.some(
      ({ code }) => code === 'requirements_pending_verification' || code === 'determining_status',
    );
  return { enabled, need: isChecking ? 'review' : 'support' };
}

export function toSavedCard({ id, card }: Stripe.PaymentMethod): SavedCard {
  if (card === undefined) throw unexpected('card');
  return {
    ref: id,
    brand: card.brand,
    last4: card.last4,
    expMonth: card.exp_month,
    expYear: card.exp_year,
  };
}

export function toCheckout(session: Stripe.Checkout.Session): Checkout {
  const state = toCheckoutState(session.status);
  return { checkoutRef: session.id, state, url: state === 'open' ? session.url : null };
}

export function toCheckoutState(status: string | null): Checkout['state'] {
  const state = (['open', 'complete', 'expired'] as const).find((word) => word === status);
  if (state === undefined) throw unexpected(status);
  return state;
}

/** Needs `latest_invoice` as an object. */
export function toSubscription(subscription: Stripe.Subscription): ProviderSubscription {
  const [item] = subscription.items.data;
  if (item === undefined) throw unexpected('items');
  const bill = subscription.latest_invoice;
  if (typeof bill === 'string') throw unexpected('latest_invoice');
  const periodEndsAt = item.current_period_end;
  const {
    ended_at: endedAt,
    cancel_at: cancelAt,
    cancel_at_period_end: endsWithPeriod,
  } = subscription;
  const endsAt = endedAt ?? cancelAt ?? (endsWithPeriod ? periodEndsAt : null);
  return {
    ref: subscription.id,
    subscriptionId: subscription.metadata['subscription_id'] ?? null,
    // Not the lookup key: that moves to the new price when a price changes, and people keep the old one.
    plan: PAID_PLANS.find((plan) => plan === item.price.metadata['plan']) ?? null,
    status: toSubscriptionStatus(subscription.status),
    periodEndsAt: fromSeconds(periodEndsAt),
    endsAt: endsAt === null ? null : fromSeconds(endsAt),
    isPaid: bill?.status === 'paid',
  };
}

export function toSubscriptionStatus(status: string): ProviderSubscription['status'] {
  switch (status) {
    case 'incomplete':
      return 'incomplete';
    case 'past_due':
      return 'past_due';
    case 'active':
    case 'trialing':
      return 'active';
    case 'unpaid':
    case 'paused':
      return 'stopped';
    case 'canceled':
    case 'incomplete_expired':
      return 'ended';
    default:
      throw unexpected(status);
  }
}
