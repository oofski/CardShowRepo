import { sellerAccounts, subscriptions } from '@app/db';
import { eq } from 'drizzle-orm';

import {
  admins,
  type Caller,
  everyone,
  type Expected,
  owners,
  type Route,
  type Scene,
} from '../permission-table.ts';

/** Someone who has lost level 1 must still be able to look at the plan and to cancel it. */
const everyOwner = (status: number): Expected => ({ ...owners(status), unverifiedOwner: status });

/** Gives the caller a plan that is paid, when they own a seller. */
async function subscribe({ api }: Scene, caller: Caller): Promise<Record<string, string>> {
  const isTheirs = eq(sellerAccounts.ownerUserId, caller?.id ?? crypto.randomUUID());
  const [seller] = await api.db.select().from(sellerAccounts).where(isTheirs);
  if (seller === undefined) return {};
  const { provider, payCheckout } = api.payments;
  const words = { sellerId: seller.id, email: 'owner@example.com' };
  const { customerRef } = await provider.createBillingCustomer(words);
  const [plan, priceCents] = ['team', 10_000] as const;
  const expiresAt = new Date(Date.now() + 60 * 60_000);
  const subscriptionId = crypto.randomUUID();
  const page = { subscriptionId, customerRef, plan, priceCents, expiresAt };
  const { checkoutRef } = await provider.openCheckout(page);
  await payCheckout(checkoutRef);
  await api.db.update(sellerAccounts).set({ billingCustomerId: customerRef }).where(isTheirs);
  const [paid] = await provider.readSubscriptions(customerRef);
  await api.db.insert(subscriptions).values({
    id: subscriptionId,
    sellerId: seller.id,
    plan,
    priceCents,
    state: 'active',
    checkoutExpiresAt: expiresAt,
    providerSubscriptionId: paid?.ref ?? null,
    periodEndsAt: paid?.periodEndsAt ?? null,
  });
  return {};
}

export const rows: Record<string, Route> = {
  'GET /v1/settings': { expected: everyone(200) },
  'GET /v1/seller/onboarding': { expected: owners(200) },
  'POST /v1/seller/refresh': { expected: everyOwner(200) },

  'GET /v1/subscriptions': { expected: everyOwner(200) },
  'POST /v1/subscriptions': { body: { plan: 'seller' }, expected: owners(201) },
  'POST /v1/subscriptions/portal': { params: subscribe, expected: everyOwner(200) },
  'POST /v1/subscriptions/cancel': { params: subscribe, expected: everyOwner(200) },

  'PATCH /v1/admin/sellers/{handle}': {
    params: async ({ owner }) => ({ handle: owner.handle }),
    body: { grantedPlan: 'corporate' },
    expected: admins(200),
  },
};
