import {
  type Caller,
  accounts,
  members,
  type Route,
  type Scene,
  verified,
} from '../permission-table.ts';
import { giveCard } from '../purchase-scene.ts';
import type { Person } from '../test-api.ts';

/** Whoever has an account with us, and not only a sign-in. */
const isPerson = (caller: Caller): caller is Person => caller !== undefined && 'handle' in caller;

/** A purchase of the bystander that is not paid. */
const unpaid = async ({ api, sellerId, bystander }: Scene) => {
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  const sale = { buyerId: bystander.id, state: 'reserved' } as const;
  const { saleId } = await api.addOnlineSale(itemId, sale);
  return { saleId };
};
/** Nobody else must see that there is a sale, also no admin. */
const onlyBuyer = { ...accounts('404 not_found'), buyer: 200 };

export const rows: Record<string, Route> = {
  'POST /v1/me/payment-methods': { expected: verified(201) },
  'GET /v1/me/payment-methods': { expected: accounts(200) },
  'DELETE /v1/me/payment-methods/{paymentMethodId}': {
    params: async ({ api }, caller) => ({
      paymentMethodId: isPerson(caller) ? await giveCard(api, caller) : 'pm_none',
    }),
    expected: accounts(204),
  },
  'GET /v1/me/address': {
    params: async ({ api }, caller) => {
      if (isPerson(caller)) await api.addAddress(caller.id);
      return {};
    },
    expected: accounts(200),
  },
  'PUT /v1/me/address': {
    body: { name: 'A', line1: '1 Main St', city: 'Dallas', region: 'TX', postalCode: '75201' },
    expected: accounts(200),
  },
  'POST /v1/sales/{saleId}/pay': { params: unpaid, expected: onlyBuyer },
  'POST /v1/sales/{saleId}/cancel': {
    params: unpaid,
    expected: { ...onlyBuyer, owner: 200, staff: 200, ownerAndStaff: 200 }, // staff there
  },
  // Without a level since M5: a purchase has to be found after a new email address too.
  'GET /v1/sales': { query: '?as=buyer', expected: accounts(200) },
  'GET /v1/seller/sold-lately': { query: '?timeZone=America/Chicago', expected: members(200) },
};
