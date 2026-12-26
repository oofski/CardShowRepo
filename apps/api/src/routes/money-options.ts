import type { PaymentDependencies } from '@app/payments';
import type { PhotoStorage } from '@app/providers';

/** For the routes that end up at the payment provider. */
export interface MoneyRouteOptions extends PaymentDependencies {
  storage: PhotoStorage;
}
