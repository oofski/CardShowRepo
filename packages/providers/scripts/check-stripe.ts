// Runs the list that our stand-in for Stripe has to pass against Stripe itself, with the test key of a
// developer. So it shows that the two agree. It leaves customers and payments in the test account.
import { randomUUID } from 'node:crypto';

import { businessConfig, loadConfig } from '@app/config';

import { createStripePayments, type PaymentProvider } from '../src/index.ts';
import { askStripe, createStripeClient } from '../src/stripe-client.ts';

interface ContractHelpers {
  cards: { works: string; declined: string; needsBuyer: string };
  finishAsBuyer: (paymentRef: string) => Promise<void>;
  unique: string;
}
interface ContractCheck {
  name: string;
  check: (provider: PaymentProvider, helpers: ContractHelpers) => Promise<void>;
}

// Both refuse a live key, so this can never move real money.
const { stripe, appUrl } = loadConfig(process.env);
const { secretKey, webhookSecret } = stripe;
if (secretKey === undefined) {
  throw new Error('STRIPE_SECRET_KEY is missing. See "Stripe" in docs/RUNBOOK.md');
}
const options = { secretKey, timeoutMs: 20_000, retries: 2 };
const client = createStripeClient(options);
const { plans } = businessConfig;
const payments = createStripePayments({ ...options, webhookSecret, appUrl, plans });

const helpers: ContractHelpers = {
  // Stripe accepts these names in place of a saved card. The money of the first one is there at once, so
  // that it can be refunded and passed on.
  cards: {
    works: 'pm_card_bypassPending',
    declined: 'pm_card_chargeDeclined',
    needsBuyer: 'pm_card_authenticationRequired',
  },
  // Nobody can answer a bank without a browser, so this buyer takes another card.
  finishAsBuyer: async (paymentRef) => {
    const card = { payment_method: 'pm_card_bypassPending' };
    await askStripe(() => client.v1.paymentIntents.confirm(paymentRef, card));
  },
  unique: randomUUID(),
};

const list = '../src/testing/payment-contract.ts';
// The types are above, because the list is written at the same time as this script.
const { paymentContract } = (await import(list)) as { paymentContract: ContractCheck[] };

let failures = 0;
for (const { name, check } of paymentContract) {
  try {
    await check(payments, helpers);
    process.stdout.write(`ok      ${name}\n`);
  } catch (error) {
    failures += 1;
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : undefined;
    const why = cause === undefined ? '' : ` (${cause.name}: ${cause.message})`;
    process.stdout.write(`FAILED  ${name}: ${String(error)}${why}\n`);
  }
}
for (const problem of await payments.findProblems()) process.stdout.write(`Set-up: ${problem}\n`);
if (failures > 0) process.exitCode = 1;
process.stdout.write(`${paymentContract.length - failures} of ${paymentContract.length} passed.\n`);
