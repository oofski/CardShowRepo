import { users } from '@app/db';
import { eq } from 'drizzle-orm';

import {
  accounts,
  type Caller,
  members,
  type Route,
  type Scene,
  theseMembers,
  verified,
} from '../permission-table.ts';
import { giveCard } from '../purchase-scene.ts';
import type { Person } from '../test-api.ts';

const SLAB = { grader: 'PSA', grade: '10' } as const;
/** Whoever has an account with us, and not only a sign-in. */
const isPerson = (caller: Caller): caller is Person => caller !== undefined && 'handle' in caller;

/** The saved card of the caller. A body is made after the params, and does not know who sends it. */
let ownCard = '';
/** An item of the seller in the scene that a bid fits. */
let itemId = '';

const bidOfBystander = async ({ api, sellerId, owner, bystander }: Scene) => {
  const cardId = await api.addCard();
  const slab = { cardId, ...SLAB, certNumber: '84512277' };
  itemId = await api.addItem(sellerId, { ...slab, visibility: 'live', ships: true });
  await api.addAddress(bystander.id);
  await api.db.update(users).set({ verificationLevel: 2 }).where(eq(users.id, owner.id));
  return { bidId: await api.addBid({ cardId, buyerId: bystander.id }) };
};

export const rows: Record<string, Route> = {
  'POST /v1/bids': {
    params: async ({ api }, caller) => {
      ownCard = isPerson(caller) ? await giveCard(api, caller) : 'pm_none';
      return {};
    },
    body: async ({ api }) => ({
      cardId: await api.addCard(),
      slab: SLAB,
      amountCents: 1_000,
      isAnonymous: true,
      paymentMethodId: ownCard,
    }),
    expected: verified(201),
  },
  'GET /v1/bids': { query: '?tab=open', expected: accounts(200) },
  'POST /v1/bids/{bidId}/withdraw': {
    params: bidOfBystander,
    expected: { ...accounts('404 not_found'), buyer: 200 },
  },
  'POST /v1/bids/{bidId}/accept': {
    params: bidOfBystander,
    body: async () => ({ itemId }),
    expected: theseMembers(200),
  },
  // Without a level: it only shows what is on the public pages.
  'GET /v1/seller/bids': { expected: { ...members(200), unverifiedOwner: 200 } },
};
