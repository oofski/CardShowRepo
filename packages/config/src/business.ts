import { z } from 'zod';

/**
 * Fees, limits, expiry windows and plan prices (AGENTS.md ground rule 6).
 *
 * Change a number here, never in feature code. Business rules in packages/domain take these values
 * as arguments, so a test can pass its own. Rates are whole basis points (1 bp = 0.01%) and money is
 * whole cents, so no floating point number is ever stored.
 */
const cents = z.int().nonnegative();
const basisPoints = z.int().min(0).max(10_000);
const minutes = z.int().positive();

const planSchema = z.strictObject({
  /** null = price agreed per customer. */
  monthlyPriceCents: cents.nullable(),
  /** null = unlimited. Counts every item that is not private. */
  publishedItemLimit: z.int().positive().nullable(),
  /** The app's own fee on an online sale. 0 = the seller pays processing only. */
  appFeeBps: basisPoints,
});

export const businessConfigSchema = z.strictObject({
  currency: z.literal('USD'),
  /** Estimated card processing cost: rate on the whole charge, plus a fixed amount. */
  processing: z.strictObject({ rateBps: basisPoints, fixedCents: cents }),
  plans: z.strictObject({
    free: planSchema,
    seller: planSchema,
    team: planSchema,
    corporate: planSchema,
  }),
  windows: z.strictObject({
    boothOfferMinutes: minutes,
    boothHoldMinutes: minutes,
    onlineOfferMinutes: minutes,
    bidMinutes: minutes,
    /** Time after delivery to report a problem. The payout waits for it. */
    inspectionMinutes: minutes,
  }),
});

export type BusinessConfig = z.infer<typeof businessConfigSchema>;
export type PlanId = keyof BusinessConfig['plans'];

const HOUR = 60;

export const businessConfig: BusinessConfig = businessConfigSchema.parse({
  currency: 'USD',
  processing: { rateBps: 290, fixedCents: 30 }, // PRD section 6: 2.9% + 30 cents
  plans: {
    // PRD section 6. The ids are internal names: the PRD only names plans by price.
    free: { monthlyPriceCents: 0, publishedItemLimit: 50, appFeeBps: 400 },
    seller: { monthlyPriceCents: 3_000, publishedItemLimit: null, appFeeBps: 0 },
    team: { monthlyPriceCents: 10_000, publishedItemLimit: null, appFeeBps: 0 },
    corporate: { monthlyPriceCents: null, publishedItemLimit: null, appFeeBps: 0 },
  },
  windows: {
    boothOfferMinutes: 30, // DEAL-6
    boothHoldMinutes: 30, // DEAL-6
    onlineOfferMinutes: 48 * HOUR, // DEAL-7
    bidMinutes: 48 * HOUR, // DEAL-7
    inspectionMinutes: 48 * HOUR, // PAY-2, TRUST-3
  },
});
