// Makes what the app needs in our Stripe account: the prices of the plans, and the settings of the page
// where sellers manage their plan. Safe to repeat. Then it says what only a person can do.
import { businessConfig, loadConfig } from '@app/config';

import { createStripePayments } from '../src/index.ts';
import { askStripe, createStripeClient } from '../src/stripe-client.ts';
import { STRIPE_EVENTS } from '../src/stripe-events.ts';
import { prepareStripe } from '../src/stripe-setup.ts';

const { stripe, appUrl } = loadConfig(process.env);
const { secretKey, webhookSecret } = stripe;
if (secretKey === undefined) {
  throw new Error('STRIPE_SECRET_KEY is missing. See "Stripe" in docs/RUNBOOK.md');
}
const { plans } = businessConfig;
const options = { secretKey, timeoutMs: 20_000, retries: 2 };
const print = (lines: string[]) => process.stdout.write(`${lines.join('\n')}\n`);

const done = await askStripe(() => prepareStripe(createStripeClient(options), plans));
print(done.length === 0 ? ['Everything was there already.'] : done);

const payments = createStripePayments({ ...options, webhookSecret, appUrl, plans, isOn: true });
const problems = await payments.findProblems();
if (problems.length > 0) print(['', 'Still wrong:', ...problems.map((problem) => `- ${problem}`)]);

print([
  '',
  'Only a person can do the rest, in the Stripe Dashboard. docs/RUNBOOK.md explains each step:',
  '- Connect: switch it on, accept that we cover what sellers owe, and confirm who you are.',
  '- Our own payouts to our bank: manual.',
  '- One webhook to https://<address of our API>/v1/webhooks/stripe, for events of "Your account", as',
  `  "thin" events. Its signing secret (whsec_...) goes into STRIPE_WEBHOOK_SECRET${webhookSecret === undefined ? ', which is empty' : ''}. The events:`,
  ...Object.keys(STRIPE_EVENTS).map((type) => `    ${type}`),
]);
