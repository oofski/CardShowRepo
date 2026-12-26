import { ProviderUnavailableError } from './errors.ts';
import type { PaymentProvider } from './payments.ts';

/** For a developer's machine without a key. Everything works but what needs the payment provider. */
export function createNoPayments(): PaymentProvider {
  const unavailable = () => new ProviderUnavailableError('Payments', new Error('No key is set'));
  const refuse = async (): Promise<never> => {
    throw unavailable();
  };
  return {
    createSellerAccount: refuse,
    createSellerLink: refuse,
    readSellerAccount: refuse,
    createCustomer: refuse,
    startSavingCard: refuse,
    listCards: refuse,
    removeCard: refuse,
    createPayment: refuse,
    confirmPayment: refuse,
    readPayment: refuse,
    cancelPayment: refuse,
    findRefund: refuse,
    refund: refuse,
    findTransfer: refuse,
    transfer: refuse,
    reverse: refuse,
    readChargeback: refuse,
    listChargebacks: refuse,
    listRefunds: refuse,
    createBillingCustomer: refuse,
    openCheckout: refuse,
    closeCheckout: refuse,
    openPortal: refuse,
    readSubscriptions: refuse,
    cancelSubscription: refuse,
    readEvent: () => {
      throw unavailable();
    },
    findProblems: async () => ['No key is set'],
  };
}
