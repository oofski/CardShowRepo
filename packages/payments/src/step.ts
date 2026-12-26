import type { PaymentDependencies } from './dependencies.ts';

/**
 * Brings the money of a sale to where its state wants it: a charge, a stop, a refund, a payout. It asks the
 * provider first what is true, so it can run at any time, twice at once, and after any lost answer.
 */
export async function stepSale(_deps: PaymentDependencies, _saleId: string): Promise<void> {
  throw new Error('Not built yet');
}

/** Only copies what the provider says about the payment of a sale. For a buyer who has just paid. */
export async function readPaymentOf(_deps: PaymentDependencies, _saleId: string): Promise<void> {
  throw new Error('Not built yet');
}
