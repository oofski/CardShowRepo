import { createHash } from 'node:crypto';

import Stripe from 'stripe';

import { PaymentsOffError, ProviderRefusedError } from './errors.ts';
import type { Payment, PaymentProvider } from './payments.ts';
import {
  CARD_GONE,
  idOf,
  toChargeback,
  toCheckout,
  toCheckoutState,
  toPayment,
  toRefund,
  toSavedCard,
  toSellerAccountState,
  toSubscription,
  toSubscriptionStatus,
  toTransfer,
  toWholeRefund,
} from './stripe-answers.ts';
import {
  askStripe,
  createStripeClient,
  type StripeClientOptions,
  unavailable,
} from './stripe-client.ts';
import { readStripeEvent } from './stripe-events.ts';
import {
  findPortal,
  findPrice,
  findStripeProblems,
  isRightPrice,
  type PlanPrices,
} from './stripe-setup.ts';

/** The API waits 8 seconds and repeats once, because someone is looking. The worker 20 seconds, twice. */
export interface StripePaymentsOptions extends Omit<StripeClientOptions, 'secretKey'> {
  /** undefined = every function throws PaymentsOffError. */
  secretKey: string | undefined;
  webhookSecret: string | undefined;
  /** Whether something new may begin. */
  isOn: boolean;
  /** The web app, no slash at the end. */
  appUrl: string;
  plans: PlanPrices;
}

/** Asks nobody and begins nothing, whatever the settings say. For the test world (D73). */
export const createPaymentsOff = (
  options: Pick<StripePaymentsOptions, 'appUrl' | 'plans'>,
): PaymentProvider =>
  createStripePayments({
    ...options,
    secretKey: undefined,
    webhookSecret: undefined,
    isOn: false,
    timeoutMs: 1_000,
    retries: 0,
  });

/** Stripe in test mode. The money of buyers stays in our balance there until a sale is over. */
export function createStripePayments(options: StripePaymentsOptions): PaymentProvider {
  const { secretKey, webhookSecret, appUrl, plans } = options;
  const client = secretKey === undefined ? null : createStripeClient({ ...options, secretKey });

  // Pages of the web app that Stripe sends people back to. That someone is back proves nothing.
  const payoutsPage = `${appUrl}/seller/payouts`;
  const planPage = `${appUrl}/seller/plan`;

  function ask<T>(work: (stripe: Stripe) => Promise<T>): Promise<T> {
    return askStripe(() => {
      if (client === null) throw new PaymentsOffError();
      return work(client);
    });
  }

  /** A refusal is an answer as well: the payment itself says what has happened. */
  function settle(
    paymentRef: string,
    work: (stripe: Stripe) => Promise<Stripe.PaymentIntent>,
  ): Promise<Payment> {
    return ask(async (stripe) => {
      try {
        return toPayment(await work(stripe));
      } catch (error) {
        const isAnswer =
          error instanceof Stripe.errors.StripeError &&
          (error.type === 'StripeCardError' || error.code === UNEXPECTED_STATE);
        if (!isAnswer) throw error;
        // Not the payment inside the error, because that has no refunds.
        return toPayment(await stripe.v1.paymentIntents.retrieve(paymentRef, WITH_CHARGE));
      }
    });
  }

  return {
    isOn: options.isOn,
    canAsk: client !== null,

    async createSellerAccount({ sellerId, email, handle, version = 0 }) {
      const account = await ask((stripe) =>
        stripe.v2.core.accounts.create(
          {
            contact_email: email,
            display_name: handle,
            identity: { country: 'us' },
            dashboard: 'express',
            // We pay the fees of Stripe and cover what a seller owes. This dashboard needs both.
            defaults: {
              currency: 'usd',
              responsibilities: { fees_collector: 'application', losses_collector: 'application' },
            },
            configuration: {
              recipient: {
                capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
              },
            },
            metadata: { seller_id: sellerId },
          },
          { idempotencyKey: keyFor(`seller:${sellerId}`, email, handle, `${version}`) },
        ),
      );
      return { accountRef: account.id };
    },

    async createSellerLink({ accountRef, page }) {
      const refresh_url = `${payoutsPage}?link=expired`;
      const { url } = await ask((stripe) =>
        stripe.v2.core.accountLinks.create({
          account: accountRef,
          use_case:
            page === 'onboarding'
              ? {
                  type: 'account_onboarding',
                  account_onboarding: { refresh_url, return_url: payoutsPage },
                }
              : { type: 'account_dashboard', account_dashboard: { refresh_url } },
        }),
      );
      return { url };
    },

    readSellerAccount: (accountRef) =>
      ask(async (stripe) =>
        toSellerAccountState(
          await stripe.v2.core.accounts.retrieve(accountRef, {
            include: ['configuration.recipient', 'requirements'],
          }),
        ),
      ),

    async createCustomer({ userId }) {
      const customer = await ask((stripe) =>
        stripe.v1.customers.create(
          { metadata: { user_id: userId } },
          { idempotencyKey: `customer:${userId}` },
        ),
      );
      return { customerRef: customer.id };
    },

    async startSavingCard(customerRef) {
      const { client_secret: clientSecret } = await ask((stripe) =>
        stripe.v1.setupIntents.create({
          customer: customerRef,
          allowed_payment_method_types: ['card'],
          usage: 'off_session',
        }),
      );
      if (clientSecret === null) throw unavailable('UnexpectedAnswer', 'client_secret');
      return { clientSecret };
    },

    listCards: (customerRef) =>
      ask(async (stripe) => (await findCards(stripe, customerRef)).map(toSavedCard)),

    async removeCard({ customerRef, cardRef }) {
      if (!(await ask((stripe) => hasCard(stripe, customerRef, cardRef)))) return false;
      try {
        await ask((stripe) => stripe.v1.paymentMethods.detach(cardRef));
        return true;
      } catch (error) {
        if (error instanceof ProviderRefusedError) return false; // removed a moment ago
        throw error;
      }
    },

    async createPayment({ key, saleId, customerRef, amountCents }) {
      const intent = await ask((stripe) =>
        stripe.v1.paymentIntents.create(
          {
            amount: amountCents,
            currency: 'usd',
            customer: customerRef,
            allowed_payment_method_types: ['card'],
            transfer_group: saleId,
            metadata: { sale_id: saleId },
          },
          { idempotencyKey: key },
        ),
      );
      return { paymentRef: intent.id };
    },

    confirmPayment: ({ key, paymentRef, cardRef }) =>
      settle(paymentRef, async (stripe) => {
        try {
          return await stripe.v1.paymentIntents.confirm(
            paymentRef,
            { payment_method: cardRef, off_session: true, ...WITH_CHARGE },
            { idempotencyKey: key },
          );
        } catch (error) {
          const isWrong = error instanceof Stripe.errors.StripeInvalidRequestError;
          if (!isWrong || error.code === UNEXPECTED_STATE) throw error;
          // How Stripe says that a card is gone is not documented, so look whether the buyer has it.
          const { customer } = await stripe.v1.paymentIntents.retrieve(paymentRef);
          if (customer === null || (await hasCard(stripe, idOf(customer), cardRef))) throw error;
          // The payment does not change by such a try. Without a note it would look untried for ever.
          const metadata = { [CARD_GONE]: 'true' };
          return stripe.v1.paymentIntents.update(paymentRef, { metadata, ...WITH_CHARGE });
        }
      }),

    readPayment: (paymentRef) =>
      ask(async (stripe) =>
        toPayment(await stripe.v1.paymentIntents.retrieve(paymentRef, WITH_CHARGE)),
      ),

    // Without a key of ours. With one, Stripe would repeat an old no for a day.
    cancelPayment: (paymentRef) =>
      settle(paymentRef, (stripe) =>
        stripe.v1.paymentIntents.cancel(paymentRef, {
          cancellation_reason: 'abandoned',
          ...WITH_CHARGE,
        }),
      ),

    findRefund: (paymentRef) =>
      ask(async (stripe) => {
        const filter = { payment_intent: paymentRef, limit: 100, expand: ['data.charge'] };
        return toWholeRefund(await all(stripe.v1.refunds.list(filter)), paymentRef);
      }),

    // No amount means all that is left.
    refund: ({ key, paymentRef }) =>
      ask(async (stripe) =>
        toRefund(
          await stripe.v1.refunds.create({ payment_intent: paymentRef }, { idempotencyKey: key }),
          paymentRef,
        ),
      ),

    async readRefund(ref) {
      try {
        return toOwnRefund(await ask((stripe) => stripe.v1.refunds.retrieve(ref)));
      } catch (error) {
        if (error instanceof ProviderRefusedError) return undefined;
        throw error;
      }
    },

    findTransfer: (saleId) =>
      ask(async (stripe) => {
        const { data } = await stripe.v1.transfers.list({ transfer_group: saleId, limit: 1 });
        return data[0] && toTransfer(data[0]);
      }),

    transfer: ({ key, saleId, accountRef, chargeRef, amountCents }) =>
      ask(async (stripe) =>
        toTransfer(
          await stripe.v1.transfers.create(
            {
              amount: amountCents,
              currency: 'usd',
              destination: accountRef,
              // It works before the money of the charge has arrived, and never takes more than that.
              source_transaction: chargeRef,
              transfer_group: saleId,
            },
            { idempotencyKey: key },
          ),
        ),
      ),

    async reverse({ key, transferRef }) {
      const reversal = await ask((stripe) =>
        stripe.v1.transfers.createReversal(transferRef, {}, { idempotencyKey: key }),
      );
      return { reversalRef: reversal.id };
    },

    readChargeback: (ref) =>
      ask(async (stripe) => toChargeback(await stripe.v1.disputes.retrieve(ref))),

    listChargebacks: (since) =>
      ask(async (stripe) => (await all(stripe.v1.disputes.list(from(since)))).map(toChargeback)),

    listRefunds: (since) =>
      ask(async (stripe) =>
        (await all(stripe.v1.refunds.list(from(since)))).flatMap(
          (refund) => toOwnRefund(refund) ?? [],
        ),
      ),

    async createBillingCustomer({ sellerId, email }) {
      const customer = await ask((stripe) =>
        stripe.v1.customers.create(
          { email, metadata: { seller_id: sellerId } },
          { idempotencyKey: keyFor(`billing-customer:${sellerId}`, email) },
        ),
      );
      return { customerRef: customer.id };
    },

    openCheckout: ({ subscriptionId, customerRef, plan, priceCents, expiresAt }) =>
      ask(async (stripe) => {
        const price = await findPrice(stripe, plan);
        if (price === undefined || !isRightPrice(price, plan, priceCents)) {
          throw new ProviderRefusedError('Stripe', 'price_not_set_up');
        }
        const { id } = await stripe.v1.checkout.sessions.create(
          {
            mode: 'subscription',
            customer: customerRef,
            line_items: [{ price: price.id, quantity: 1 }],
            allowed_payment_method_types: ['card'],
            subscription_data: { metadata: { subscription_id: subscriptionId } },
            expires_at: Math.floor(expiresAt.getTime() / 1_000),
            success_url: `${planPage}?checkout=done`,
            cancel_url: planPage,
          },
          { idempotencyKey: `checkout:${subscriptionId}` },
        );
        // The second time Stripe repeats its first answer, and the page can be paid or over by now.
        return toCheckout(await stripe.v1.checkout.sessions.retrieve(id));
      }),

    async closeCheckout(checkoutRef) {
      const session = await ask((stripe) => stripe.v1.checkout.sessions.expire(checkoutRef)).catch(
        (error: unknown) => {
          // Only an open page can be closed.
          if (!(error instanceof ProviderRefusedError)) throw error;
          return ask((stripe) => stripe.v1.checkout.sessions.retrieve(checkoutRef));
        },
      );
      const state = toCheckoutState(session.status);
      if (state === 'open') throw unavailable('UnexpectedAnswer', state);
      return state;
    },

    openPortal: (customerRef) =>
      ask(async (stripe) => {
        const portal = await findPortal(stripe);
        if (portal === undefined) throw new ProviderRefusedError('Stripe', 'portal_not_set_up');
        const { url } = await stripe.v1.billingPortal.sessions.create({
          customer: customerRef,
          configuration: portal.id,
          return_url: planPage,
        });
        return { url };
      }),

    readSubscriptions: (customerRef) =>
      ask(async (stripe) => {
        const filter = {
          customer: customerRef,
          status: 'all', // also those that are over
          limit: 100,
          expand: ['data.latest_invoice'],
        };
        return (await all(stripe.v1.subscriptions.list(filter))).map(toSubscription);
      }),

    async cancelSubscription({ subscriptionRef, when }) {
      try {
        await ask((stripe) =>
          when === 'now'
            ? stripe.v1.subscriptions.cancel(subscriptionRef)
            : stripe.v1.subscriptions.update(subscriptionRef, {
                cancel_at: 'min_period_end',
                proration_behavior: 'none',
              }),
        );
      } catch (error) {
        if (!(error instanceof ProviderRefusedError)) throw error;
        // It can be over already, also by our own request when its answer was lost.
        const { status } = await ask((s) => s.v1.subscriptions.retrieve(subscriptionRef));
        if (toSubscriptionStatus(status) !== 'ended') throw error;
      }
    },

    readEvent(rawBody, signature) {
      if (client === null || webhookSecret === undefined) throw new PaymentsOffError();
      return readStripeEvent(client, webhookSecret, rawBody, signature);
    },

    findProblems: () => ask((stripe) => findStripeProblems(stripe, plans)),
  };
}

/** The payment was paid or stopped before. */
const UNEXPECTED_STATE = 'payment_intent_unexpected_state';

/** The charge knows how much was given back. */
const WITH_CHARGE = { expand: ['latest_charge'] };

const from = (since: Date) => ({
  created: { gte: Math.floor(since.getTime() / 1_000) },
  limit: 100,
});

/** Without a payment it is not ours. */
const toOwnRefund = (refund: Stripe.Refund) =>
  refund.payment_intent === null ? undefined : toRefund(refund, idOf(refund.payment_intent));

const findCards = (stripe: Stripe, customerRef: string) =>
  all(stripe.v1.customers.listPaymentMethods(customerRef, { type: 'card', limit: 100 }));

/** Looks through the list, because the id can be any text of a phone and must not get into an address. */
async function hasCard(stripe: Stripe, customerRef: string, cardRef: string): Promise<boolean> {
  return (await findCards(stripe, customerRef)).some(({ id }) => id === cardRef);
}

/** The package asks for page after page. */
async function all<T>(list: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const one of list) found.push(one);
  return found;
}

/**
 * Stripe refuses a key that comes again with other words, for up to 30 days, and people change their email
 * address. So the key changes with them. An account that nobody has saved then stays behind, empty.
 */
function keyFor(start: string, ...words: string[]): string {
  return `${start}:${createHash('sha256').update(JSON.stringify(words)).digest('hex')}`;
}
