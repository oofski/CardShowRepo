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
