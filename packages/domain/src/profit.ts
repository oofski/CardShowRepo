import type { DealState } from './sales.ts';

/** The days of a report, both included: 2026-03-07. Without one of them it has no such end. */
export interface ReportDays {
  from?: string | undefined;
  to?: string | undefined;
}

/**
 * When the days of a report begin and end on the clock of the seller. The end is the first moment after them.
 * A day has 23 or 25 hours when the clock changes, and in some places no midnight.
 */
export function reportMoments(
  { from, to }: ReportDays,
  timeZone: string,
): { start: Date | undefined; end: Date | undefined } {
  const startOf = (day: Temporal.PlainDate) =>
    new Date(day.toZonedDateTime(timeZone).epochMilliseconds);
  return {
    start: from === undefined ? undefined : startOf(Temporal.PlainDate.from(from)),
    end: to === undefined ? undefined : startOf(Temporal.PlainDate.from(to).add({ days: 1 })),
  };
}

/**
 * The sales in a report: from the payment on, or the cost of a card that was sold would be in no report until its
 * sale is over. One that was refunded is counted next to them.
 */
export const REPORTED_STATES = [
  'sold',
  'shipped',
  'delivered',
  'disputed',
  'completed',
] as const satisfies DealState[];

/** Some sales together. The revenue is all that the buyers paid, with shipping. */
interface Sold {
  count: number;
  revenueCents: number;
  /** What was kept of it for the card processing and for the app. */
  feesCents: number;
}

/** What a seller sold and spent, for example at one show. */
export interface Takings {
  known: Sold & { costCents: number };
  /** Of items whose cost nobody has filled in. */
  unknown: Sold;
  refunded: { count: number; revenueCents: number };
  expensesCents: number;
}

/**
 * Adds up what was sold and spent (SELL-1). A sale without a known cost is counted next to the profit and
 * never in it: with a cost of 0 it would invent one (D25).
 */
export function profitReport(parts: readonly Takings[]) {
  const sum = (read: (part: Takings) => number) =>
    parts.reduce((total, part) => total + read(part), 0);
  const ofKnownCost = {
    count: sum(({ known }) => known.count),
    revenueCents: sum(({ known }) => known.revenueCents),
    feesCents: sum(({ known }) => known.feesCents),
    costCents: sum(({ known }) => known.costCents),
  };
  const withoutCost = {
    count: sum(({ unknown }) => unknown.count),
    revenueCents: sum(({ unknown }) => unknown.revenueCents),
    feesCents: sum(({ unknown }) => unknown.feesCents),
  };
  const expensesCents = sum((part) => part.expensesCents);
  const { revenueCents, feesCents, costCents } = ofKnownCost;
  return {
    sales: {
      count: ofKnownCost.count + withoutCost.count,
      revenueCents: revenueCents + withoutCost.revenueCents,
      feesCents: feesCents + withoutCost.feesCents,
    },
    ofKnownCost,
    withoutCost,
    refunded: {
      count: sum(({ refunded }) => refunded.count),
      revenueCents: sum(({ refunded }) => refunded.revenueCents),
    },
    expensesCents,
    profitCents: revenueCents - feesCents - costCents - expensesCents,
  };
}

/** Of one sale, without the expenses. null = the cost is not known. */
export function saleProfit(sellerCents: number, costCents: number | null): number | null {
  return costCents === null ? null : sellerCents - costCents;
}
