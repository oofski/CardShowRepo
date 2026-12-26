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
  /** null = unlimited. Counts what is published and not sold yet. */
  publishedItemLimit: z.int().positive().nullable(),
  /** The app's own fee on an online sale. 0 = the seller pays processing only. */
  appFeeBps: basisPoints,
  /** Whether the owner can invite staff to sell under the seller account. */
  staffLogins: z.boolean(),
});

export const businessConfigSchema = z.strictObject({
  currency: z.literal('USD'),
  /** Everyone confirms at sign-up that they are at least this old. */
  minimumAge: z.int().positive(),
  /** How a seller earns level 3 without an admin. null = only an admin grants it. */
  trustedLevel: z.strictObject({ completedSales: z.int().positive().nullable() }),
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
    staffInviteMinutes: minutes,
    /** How long a booth sale can be taken back, from when it reached us. */
    undoBoothSaleMinutes: minutes,
  }),
  /** How many open offers one buyer can have, on all items together. */
  openOffersPerBuyer: z.int().positive(),
  /** How old a booth sale can be when a phone sends it. More is probably a wrong year. */
  boothSaleMostDaysAgo: z.int().positive(),
  messages: z.strictObject({
    /** In characters. */
    maxLength: z.int().positive(),
    reportNoteLength: z.int().positive(),
  }),
  /** Our own limit for each grader. The one of PSA is per account, so take it from their portal. */
  certLookupsPerDay: z.int().nonnegative(),
  photos: z.strictObject({
    /** What the app sends after it has made the picture smaller (docs/SLAB_CAPTURE.md). */
    uploadBytes: z.int().positive(),
    /** For one item, with its front and back. */
    perItem: z.int().positive(),
    viewLinkMinutes: minutes,
    /** How long a seller can see why a photo was rejected. */
    showRejectedMinutes: minutes,
  }),
  inventory: z.strictObject({
    /** How many items one request can publish or take down. */
    bulkItems: z.int().positive(),
    importRows: z.int().positive(),
    importBytes: z.int().positive(),
  }),
  shows: z.strictObject({
    /** More is probably a mistake: a show that comes every month is a show of its own each time. */
    maxDays: z.int().positive(),
  }),
  search: z.strictObject({
    /** More than this are not counted: "1,000+". */
    countUpTo: z.int().positive(),
    /** How many listings a search tries in their order, before it collects everything that fits. */
    walk: z.int().positive(),
    /** How old the words may be that typing mistakes are corrected with. */
    knownWordsMinutes: minutes,
  }),
});

export type BusinessConfig = z.infer<typeof businessConfigSchema>;
export type PlanId = keyof BusinessConfig['plans'];

const HOUR = 60;

export const businessConfig: BusinessConfig = businessConfigSchema.parse({
  currency: 'USD',
  minimumAge: 18, // decision D8
  trustedLevel: { completedSales: null }, // not decided yet, see D9
  processing: { rateBps: 290, fixedCents: 30 }, // PRD section 6: 2.9% + 30 cents
  plans: {
    // PRD section 6. The ids are internal names: the PRD only names plans by price.
    free: { monthlyPriceCents: 0, publishedItemLimit: 50, appFeeBps: 400, staffLogins: false },
    seller: {
      monthlyPriceCents: 3_000,
      publishedItemLimit: null,
      appFeeBps: 0,
      staffLogins: false,
    },
    team: { monthlyPriceCents: 10_000, publishedItemLimit: null, appFeeBps: 0, staffLogins: true },
    corporate: {
      monthlyPriceCents: null,
      publishedItemLimit: null,
      appFeeBps: 0,
      staffLogins: true,
    },
  },
  windows: {
    boothOfferMinutes: 30, // DEAL-6
    boothHoldMinutes: 30, // DEAL-6
    onlineOfferMinutes: 48 * HOUR, // DEAL-7
    bidMinutes: 48 * HOUR, // DEAL-7
    inspectionMinutes: 48 * HOUR, // PAY-2, TRUST-3
    staffInviteMinutes: 7 * 24 * HOUR,
    undoBoothSaleMinutes: 7 * 24 * HOUR,
  },
  openOffersPerBuyer: 25,
  boothSaleMostDaysAgo: 400,
  messages: { maxLength: 2_000, reportNoteLength: 1_000 },
  certLookupsPerDay: 25,
  photos: {
    uploadBytes: 1_800_000,
    perItem: 10,
    viewLinkMinutes: HOUR,
    showRejectedMinutes: 7 * 24 * HOUR,
  },
  // Uploads are unlimited (LIST-1). These only keep one request short; a seller can send many.
  inventory: { bulkItems: 500, importRows: 5_000, importBytes: 2 * 1024 * 1024 },
  shows: { maxDays: 14 },
  search: { countUpTo: 1_000, walk: 2_000, knownWordsMinutes: 10 },
});
