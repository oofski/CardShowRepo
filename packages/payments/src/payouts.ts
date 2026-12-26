import type { PaymentDependencies } from './dependencies.ts';

/** Copies whether we can pay a seller, and with it the level of the owner. */
export async function syncPayouts(_deps: PaymentDependencies, _sellerId: string): Promise<void> {
  throw new Error('Not built yet');
}
