// What has to exist in our Stripe account before anyone can pay. `npm run stripe:prepare` makes it, and the
// API looks for it at every start.
import { createHash } from 'node:crypto';

import { PAID_PLANS, type PaidPlan } from '@app/domain';
import Stripe from 'stripe';

import { idOf } from './stripe-answers.ts';

/** From packages/config. null = nobody can buy it in the app. */
export type PlanPrices = Readonly<Record<PaidPlan, { monthlyPriceCents: number | null }>>;

/** People see these on the page of Stripe and on their invoices. */
const PRODUCT_NAMES: Record<PaidPlan, string> = { seller: 'Seller plan', team: 'Team plan' };

/** Marks our settings of the portal among those that someone made by hand. */
const PORTAL = 'seller_plans';

const PREPARE = 'Run npm run stripe:prepare';
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export async function findPrice(stripe: Stripe, plan: PaidPlan): Promise<Stripe.Price | undefined> {
  const lookup_keys = [`plan_${plan}`];
  const { data } = await stripe.v1.prices.list({ lookup_keys, active: true, limit: 1 });
  return data[0];
}

export function isRightPrice(price: Stripe.Price, plan: PaidPlan, cents: number): boolean {
  return (
    price.unit_amount === cents &&
    price.currency === 'usd' &&
    price.recurring?.interval === 'month' &&
    price.recurring.interval_count === 1 &&
    price.metadata['plan'] === plan
  );
}

export async function findPortal(
  stripe: Stripe,
): Promise<Stripe.BillingPortal.Configuration | undefined> {
  const portals = stripe.v1.billingPortal.configurations.list({ active: true, limit: 100 });
  for await (const portal of portals) if (portal.metadata?.['made_for'] === PORTAL) return portal;
  return undefined;
}

/** A new card, invoices, another plan at once, and an end with the month. Nothing else. */
function portalSettings(prices: Stripe.Price[]) {
  const features = {
    customer_update: { enabled: false },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: 'at_period_end' },
    subscription_pause: { enabled: false },
    subscription_update: {
      enabled: true,
      default_allowed_updates: ['price'],
      proration_behavior: 'always_invoice',
      products: prices.map(({ id, product }) => ({ product: idOf(product), prices: [id] })),
    },
  } satisfies Stripe.BillingPortal.ConfigurationCreateParams['features'];
  // Shows whether Stripe has these settings. Nobody can change them in the Dashboard, because they are
  // not the default ones.
  const settings = createHash('sha256').update(JSON.stringify(features)).digest('hex');
  return { features, metadata: { made_for: PORTAL, settings } };
}

/** Makes what is missing, and leaves alone what is right. Returns what it has done. */
export async function prepareStripe(stripe: Stripe, plans: PlanPrices): Promise<string[]> {
  const done: string[] = [];
  const prices: Stripe.Price[] = [];
  for (const plan of PAID_PLANS) {
    const cents = plans[plan].monthlyPriceCents;
    if (cents === null) continue;
    const found = await findPrice(stripe, plan);
    if (found && isRightPrice(found, plan, cents)) {
      prices.push(found);
      continue;
    }
    // A price can never be changed. Whoever pays the old one keeps it, and the new one takes over its key.
    const price = await stripe.v1.prices.create({
      currency: 'usd',
      unit_amount: cents,
      recurring: { interval: 'month' },
      lookup_key: `plan_${plan}`,
      transfer_lookup_key: true,
      metadata: { plan },
      // One product for each plan: the portal cannot offer two monthly prices of the same one.
      ...(found === undefined
        ? { product_data: { name: PRODUCT_NAMES[plan] } }
        : { product: idOf(found.product) }),
    });
    prices.push(price);
    done.push(`The plan "${plan}" costs ${dollars(cents)} a month now.`);
  }

  const portal = await findPortal(stripe);
  const wanted = portalSettings(prices);
  if (portal?.metadata?.['settings'] !== wanted.metadata.settings) {
    const { configurations } = stripe.v1.billingPortal;
    await (portal === undefined
      ? configurations.create(wanted)
      : configurations.update(portal.id, wanted));
    done.push('The page where sellers manage their plan is set up now.');
  }
  return done;
}

/** For a person who does not know Stripe. */
export async function findStripeProblems(stripe: Stripe, plans: PlanPrices): Promise<string[]> {
  const problems: string[] = [];
  const prices: Stripe.Price[] = [];
  for (const plan of PAID_PLANS) {
    const cents = plans[plan].monthlyPriceCents;
    if (cents === null) continue;
    const price = await findPrice(stripe, plan);
    if (price && isRightPrice(price, plan, cents)) {
      prices.push(price);
      continue;
    }
    const cost = price?.unit_amount ?? null;
    const found = cost === null ? 'has no price' : `has another price (${dollars(cost)})`;
    problems.push(
      `the plan "${plan}" cannot be bought: it ${found} at Stripe, and should cost ${dollars(cents)} a month. ${PREPARE}`,
    );
  }
  const portal = await findPortal(stripe);
  if (portal?.metadata?.['settings'] !== portalSettings(prices).metadata.settings) {
    problems.push(`the page where sellers manage their plan is not set up. ${PREPARE}`);
  }
  if (!(await hasConnect(stripe))) {
    problems.push(
      'Connect is not switched on, so no seller can be paid. Switch it on in the Stripe Dashboard',
    );
  }
  const interval = await findPayoutInterval(stripe);
  if (interval !== undefined && interval !== 'manual') {
    problems.push(
      `Stripe sends our balance to our bank by itself (${interval}), and the money of the sellers is in it. Set our payouts to manual in the Stripe Dashboard`,
    );
  }
  return problems;
}

/**
 * Whether the account can have seller accounts at all. Two more things only show when one is made: that we
 * have accepted to cover losses, and that Stripe knows who we are. `npm run stripe:check` makes one.
 */
async function hasConnect(stripe: Stripe): Promise<boolean> {
  try {
    await stripe.v2.core.accounts.list({ limit: 1 });
    return true;
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError && NO_CONNECT.has(error.code)) return false;
    throw error;
  }
}

const NO_CONNECT = new Set<string | undefined>([
  'accounts_v2_access_blocked',
  'non_connect_platform_accounts_v2_access_blocked',
]);

/** undefined = Stripe does not tell us. It is not confirmed that we can read our own settings. */
async function findPayoutInterval(stripe: Stripe): Promise<string | undefined> {
  try {
    const { payments } = await stripe.v1.balanceSettings.retrieve();
    return payments.payouts?.schedule?.interval ?? undefined;
  } catch (error) {
    const status = error instanceof Stripe.errors.StripeError ? error.statusCode : undefined;
    if (status === 400 || status === 403 || status === 404) return undefined;
    throw error;
  }
}
