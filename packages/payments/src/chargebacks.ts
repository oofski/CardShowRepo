import type { PaymentDependencies } from './dependencies.ts';

/** Copies what the bank of a buyer has done or decided. "lost" takes the money back from the sale. */
export async function copyChargeback(_deps: PaymentDependencies, _ref: string): Promise<void> {
  throw new Error('Not built yet');
}
