/** Hundredths of a percent, rounded to the cent. Half a cent goes up. */
const share = (cents: number, bps: number) => Math.floor((cents * bps + 5_000) / 10_000);

export interface FeeRates {
  /** What the provider takes for a card payment. */
  processing: { rateBps: number; fixedCents: number };
  /** Of the plan of the seller. */
  appFeeBps: number;
}

/**
 * What is taken from the seller of an online sale (AGENTS.md section 7): the processing cost, which includes
 * the shipping when the buyer pays it, and on the free plan our fee on the price. When processing costs more
 * than our fee, only processing is taken.
 */
export function feesOf(
  { priceCents, shippingCents }: { priceCents: number; shippingCents: number },
  { processing, appFeeBps }: FeeRates,
): { processingCents: number; appFeeCents: number } {
  const processingCents =
    share(priceCents + shippingCents, processing.rateBps) + processing.fixedCents;
  return {
    processingCents,
    appFeeCents: Math.max(share(priceCents, appFeeBps) - processingCents, 0),
  };
}
