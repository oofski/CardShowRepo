/** From small to large. The settings of a plan are in packages/config. */
export const PLANS = ['free', 'seller', 'team', 'corporate'] as const;
export type Plan = (typeof PLANS)[number];

/** Those that a seller can buy. An admin gives the others. */
export const PAID_PLANS = ['seller', 'team'] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];
