/** From small to large. The settings of a plan are in packages/config. */
export const PLANS = ['free', 'seller', 'team', 'corporate'] as const;
export type Plan = (typeof PLANS)[number];

/** Those that an admin can give without a payment. */
export const GRANTED_PLANS = ['seller', 'team', 'corporate'] as const;

/** Those that a seller can buy. */
export const PAID_PLANS = ['seller', 'team'] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];

/** stopped: unpaid or paused at the provider, and not over. */
export const SUBSCRIPTION_STATES = ['checkout', 'active', 'past_due', 'stopped', 'ended'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

/** What a seller has to do before we can pay them. review: wait. support: only a person can help. */
export const PAYOUT_NEEDS = ['details', 'review', 'support'] as const;
export type PayoutNeed = (typeof PAYOUT_NEEDS)[number];

/** What the provider says about a subscription. incomplete: its first payment has not come. */
export type SubscriptionAnswer = 'incomplete' | Exclude<SubscriptionState, 'checkout'>;

/**
 * The state after a look at the provider, or undefined when that is not possible. Two things can happen between
 * two looks, so a step can be left out. Only "ended" is for good: a new purchase is a new subscription.
 */
export function subscriptionAfter(
  state: SubscriptionState,
  answer: SubscriptionAnswer,
): SubscriptionState | undefined {
  if (state === 'ended') return answer === 'ended' ? 'ended' : undefined;
  if (answer !== 'incomplete') return answer;
  return state === 'checkout' ? 'checkout' : undefined;
}

/** The larger one of what an admin gave and what is paid. A renewal that failed still counts for a while. */
export function planOf(
  granted: Plan | null,
  subscription: { plan: PaidPlan; state: SubscriptionState } | undefined,
): Plan {
  const isPaid = subscription?.state === 'active' || subscription?.state === 'past_due';
  const paid = isPaid ? subscription.plan : 'free';
  return PLANS.indexOf(paid) > PLANS.indexOf(granted ?? 'free') ? paid : (granted ?? 'free');
}

/**
 * When a subscription has to be cancelled, or undefined when it goes on. What is paid for runs to its end. When
 * nothing is paid there is nothing to wait for.
 */
export function cancelWhen(subscription: {
  state: SubscriptionState;
  /** It is cancelled already, and runs until then. */
  endsAt: Date | null;
  /** The time to pay a renewal that failed is over. */
  isOverdue: boolean;
  /** The owner cancels it, is suspended, or has a plan from an admin. */
  isUnwanted: boolean;
}): 'period_end' | 'now' | undefined {
  const { state, endsAt, isOverdue, isUnwanted } = subscription;
  if (state === 'past_due' && isOverdue) return 'now';
  if (!isUnwanted || state === 'checkout' || state === 'ended') return undefined;
  if (state !== 'active') return 'now';
  return endsAt === null ? 'period_end' : undefined;
}
