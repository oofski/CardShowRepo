import type { PaymentDependencies } from './dependencies.ts';

/** Copies the subscription of a seller, and works out their plan. */
export async function syncPlan(_deps: PaymentDependencies, _sellerId: string): Promise<void> {
  throw new Error('Not built yet');
}
