import { afterEach, beforeEach, expect, it } from 'vitest';

import { createStripeClient } from '../src/stripe-client.ts';
import { prepareStripe } from '../src/stripe-setup.ts';
import {
  type Body,
  example,
  failureOf,
  KEY,
  list,
  paymentsAt,
  PLANS,
  refusal,
  startStripe,
  type StripeServer,
} from './stripe-server.ts';

const PRICES = '/v1/prices';
const PORTALS = '/v1/billing_portal/configurations';
const BALANCE = '/v1/balance_settings';

let stripe: StripeServer;
beforeEach(async () => {
  stripe = await startStripe();
  stripe.on('GET /v2/core/accounts', { data: [] });
  stripe.on(`GET ${BALANCE}`, balance('manual'));
});
afterEach(() => stripe.close());

const balance = (interval: string | null) =>
  example('balance_settings', { payments: { payouts: { schedule: { interval } } } });
const price = (plan: string, unit_amount: number, values: Body = {}) =>
  example('price', {
    id: `price_${plan}`,
    product: `prod_${plan}`,
    unit_amount,
    metadata: { plan },
    ...values,
  });
const prepare = () =>
  prepareStripe(
    createStripeClient({ secretKey: KEY, timeoutMs: 2_000, retries: 0, url: stripe.url }),
    PLANS,
  );
const findProblems = () => paymentsAt(stripe.url).findProblems();
const changes = () => stripe.requests.filter(({ method }) => method !== 'GET');

it('makes the prices and the portal in an empty account, once', async () => {
  const [seller, team] = [price('seller', 3_000), price('team', 10_000)];
  stripe.on(`GET ${PRICES}`, list());
  stripe.on(`POST ${PRICES}`, seller, team);
  stripe.on(`GET ${PORTALS}`, list());
  stripe.on(`POST ${PORTALS}`, example('billing_portal.configuration'));
  expect(await prepare()).toEqual([
    'The plan "seller" costs $30.00 a month now.',
    'The plan "team" costs $100.00 a month now.',
    'The page where sellers manage their plan is set up now.',
  ]);
  const [first, , portal] = changes();
  expect(first?.params).toEqual({
    currency: 'usd',
    unit_amount: '3000',
    'recurring[interval]': 'month',
    lookup_key: 'plan_seller',
    transfer_lookup_key: 'true',
    'metadata[plan]': 'seller',
    'product_data[name]': 'Seller plan',
  });
  expect(portal?.params).toMatchObject({
    'features[subscription_cancel][mode]': 'at_period_end',
    'features[subscription_update][proration_behavior]': 'always_invoice',
    'features[subscription_update][products][0][product]': 'prod_seller',
    'features[subscription_update][products][0][prices][0]': 'price_seller',
    'features[subscription_update][products][1][prices][0]': 'price_team',
  });

  // Now Stripe has all of it, and a second run changes nothing.
  const metadata = {
    made_for: portal?.params['metadata[made_for]'],
    settings: portal?.params['metadata[settings]'],
  };
  const made = example('billing_portal.configuration', { id: 'bpc_1', metadata });
  stripe.requests.length = 0;
  stripe.on(`GET ${PORTALS}`, list(example('billing_portal.configuration'), made));
  stripe.on(`GET ${PRICES}`, list(seller), list(team), list(seller), list(team));
  expect(await prepare()).toEqual([]);
  expect(await findProblems()).toEqual([]);
  expect(changes()).toEqual([]);

  // A new price in our settings: the product stays, and the portal gets the new one.
  stripe.on(`GET ${PRICES}`, list(price('seller', 2_500)), list(team));
  stripe.on(`POST ${PRICES}`, price('seller', 3_000, { id: 'price_new' }));
  stripe.on(`POST ${PORTALS}/bpc_1`, made);
  expect(await prepare()).toHaveLength(2);
  expect(changes().map(({ path }) => path)).toEqual([PRICES, `${PORTALS}/bpc_1`]);
  expect(changes()[0]?.params).toMatchObject({ product: 'prod_seller', unit_amount: '3000' });
  expect(changes()[0]?.params).not.toHaveProperty('product_data[name]');
});

it('tells a person what is wrong', async () => {
  stripe.on(`GET ${PRICES}`, list(), list(price('team', 9_000)));
  stripe.on(`GET ${PORTALS}`, list());
  const code = 'non_connect_platform_accounts_v2_access_blocked';
  stripe.on('GET /v2/core/accounts', refusal(403, { type: undefined, code }));
  stripe.on(`GET ${BALANCE}`, balance('daily'));
  expect(await findProblems()).toEqual([
    'the plan "seller" cannot be bought: it has no price at Stripe, and should cost $30.00 a month. Run npm run stripe:prepare',
    'the plan "team" cannot be bought: it has another price ($90.00) at Stripe, and should cost $100.00 a month. Run npm run stripe:prepare',
    'the page where sellers manage their plan is not set up. Run npm run stripe:prepare',
    'Connect is not switched on, so no seller can be paid. Switch it on in the Stripe Dashboard',
    'Stripe sends our balance to our bank by itself (daily), and the money of the sellers is in it. Set our payouts to manual in the Stripe Dashboard',
  ]);
});

it.each([
  ['refuses to tell', refusal(403, {})],
  ['does not know it', balance(null)],
])('says nothing about our payouts when Stripe %s', async (_, answer) => {
  stripe.on(`GET ${PRICES}`, list());
  stripe.on(`GET ${PORTALS}`, list());
  stripe.on(`GET ${BALANCE}`, answer);
  expect((await findProblems()).join()).not.toContain('payouts');
});

it('does not call it a problem when Stripe is away', async () => {
  stripe.on(`GET ${PRICES}`, refusal(500, {}));
  expect(await failureOf(findProblems())).toMatchObject({ name: 'ProviderUnavailableError' });
  stripe.on(`GET ${PRICES}`, list());
  stripe.on(`GET ${PORTALS}`, list());
  stripe.on(`GET ${BALANCE}`, refusal(500, {}));
  expect(await failureOf(findProblems())).toMatchObject({ name: 'ProviderUnavailableError' });
});
