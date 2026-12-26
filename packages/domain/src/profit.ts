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

/** What a seller sold and spent, for example at one show. */
export interface Takings {
  knownCount: number;
  knownRevenueCents: number;
  knownCostCents: number;
  /** Items whose cost nobody has filled in. */
  unknownCount: number;
  unknownRevenueCents: number;
  expensesCents: number;
}

/**
 * Adds up what was sold and spent (SELL-1). A sale without a known cost is counted next to the profit and
 * never in it: with a cost of 0 it would invent one (D25).
 */
export function profitReport(parts: readonly Takings[]) {
  const sum = (key: keyof Takings) => parts.reduce((total, part) => total + part[key], 0);
  const ofKnownCost = {
    count: sum('knownCount'),
    revenueCents: sum('knownRevenueCents'),
    costCents: sum('knownCostCents'),
  };
  const withoutCost = { count: sum('unknownCount'), revenueCents: sum('unknownRevenueCents') };
  const expensesCents = sum('expensesCents');
  return {
    sales: {
      count: ofKnownCost.count + withoutCost.count,
      revenueCents: ofKnownCost.revenueCents + withoutCost.revenueCents,
    },
    ofKnownCost,
    withoutCost,
    expensesCents,
    profitCents: ofKnownCost.revenueCents - ofKnownCost.costCents - expensesCents,
  };
}

/** Of one sale, without the expenses. null = the cost is not known. */
export function saleProfit(priceCents: number, costCents: number | null): number | null {
  return costCents === null ? null : priceCents - costCents;
}
