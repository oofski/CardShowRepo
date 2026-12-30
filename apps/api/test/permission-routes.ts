import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { blocks, expenses, items, messages, offers, threads, users } from '@app/db';
import { eq } from 'drizzle-orm';

import { rows as adminRows } from './permission-rows/admin.ts';
import { rows as aftercareRows } from './permission-rows/aftercare.ts';
import { rows as bidRows } from './permission-rows/bids.ts';
import { rows as collectionRows } from './permission-rows/collections.ts';
import { rows as dashboardRows } from './permission-rows/dashboard.ts';
import { rows as marketRows } from './permission-rows/market.ts';
import { rows as moneyRows } from './permission-rows/money.ts';
import { rows as newsRows } from './permission-rows/news.ts';
import { rows as planRows } from './permission-rows/plans.ts';
import { rows as teamRows } from './permission-rows/team.ts';
import { rows as testingRows } from './permission-rows/testing.ts';
import { rows as waitlistRows } from './permission-rows/waitlist.ts';
import { rows as webhookRows } from './permission-rows/webhooks.ts';
import {
  accounts,
  admins,
  evenSuspended,
  everyone,
  type Expected,
  itsOwners,
  LOCKED_OUT,
  members,
  owners,
  type Route,
  type Scene,
  theseMembers,
  theShow,
  thisOwner,
  verified,
} from './permission-table.ts';
import { DAY } from './test-api.ts';

/** The show of the scene is on one of these. */
const NEXT_DATES = Array.from({ length: 10 }, (_, day) =>
  new Date(Date.now() + day * DAY).toISOString().slice(0, 10),
);
const CSV = 'Sport,Brand,Year,Set,Player\nGolf,Upper Deck,2001,Golf,Tiger Woods';
async function makeSlab({ api, itemId }: Scene): Promise<void> {
  const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
  await api.db.update(items).set(slab).where(eq(items.id, itemId));
}
const item = async (scene: Scene) => ({ itemId: scene.itemId });
const show = async (scene: Scene) => ({ showId: scene.showId });
const booth = async ({ api, showId, sellerId }: Scene) => ({
  showId,
  boothId: await api.addBooth(showId, sellerId, { tableNumber: '214' }),
});

/** An item of the seller in the scene that is live, at a show that is on. */
async function addItemAtShow({ api, sellerId }: Scene): Promise<string> {
  const [startsAt, endsAt] = [new Date(Date.now() - DAY / 24), new Date(Date.now() + DAY / 24)];
  await api.addBooth(await api.addShow({ startsAt, endsAt }), sellerId);
  return api.addItem(sellerId, { visibility: 'live' });
}
const offerOfBuyer = async (scene: Scene) => ({
  offerId: await scene.api.addOffer(await addItemAtShow(scene), { buyerId: scene.bystander.id }),
});
/** For the two sides of an offer. Someone else must not see that it exists. */
const thisDeal = (seller: number | string, buyer: number | string): Expected => ({
  ...accounts('404 not_found'),
  owner: seller,
  staff: seller,
  ownerAndStaff: seller,
  buyer,
});
const NEEDS_LEVEL_1 = {
  unverified: '403 verification_required',
  unverifiedOwner: '403 verification_required',
};
const OFFER_ROUTES: Record<string, Route> = {
  'POST /v1/items/{itemId}/offers': {
    params: async (scene) => ({ itemId: await addItemAtShow(scene) }),
    body: { channel: 'booth', amountCents: 1_000 },
    expected: {
      ...verified(201),
      owner: '409 own_item',
      staff: '409 own_item',
      ownerAndStaff: '409 own_item',
    },
  },
  'GET /v1/offers/{offerId}': { params: offerOfBuyer, expected: thisDeal(200, 200) },
  'POST /v1/offers/{offerId}/accept': {
    params: offerOfBuyer,
    expected: { ...thisDeal(200, '409 not_your_turn'), ...NEEDS_LEVEL_1 },
  },
  'POST /v1/offers/{offerId}/counter': {
    params: offerOfBuyer,
    body: { amountCents: 2_000 },
    expected: { ...thisDeal(201, '409 not_your_turn'), ...NEEDS_LEVEL_1 },
  },
  'POST /v1/offers/{offerId}/decline': {
    params: offerOfBuyer,
    expected: thisDeal(200, '409 not_your_turn'),
  },
  'POST /v1/offers/{offerId}/withdraw': {
    params: offerOfBuyer,
    expected: thisDeal('409 not_your_turn', 200),
  },
  'POST /v1/reservations/{reservationId}/cancel': {
    params: async (scene) => {
      const itemId = await addItemAtShow(scene);
      const buyerId = scene.bystander.id;
      return { reservationId: await scene.api.holdItem(itemId, { buyerId }) };
    },
    expected: thisDeal(200, 200),
  },
  'POST /v1/reservations/{reservationId}/done': {
    params: async ({ api, sellerId, bystander }) => {
      const itemId = await api.addItem(sellerId, { inCollectionSince: new Date() });
      const reservationId = await api.holdItem(itemId, { buyerId: bystander.id });
      await api.db.update(offers).set({ inCollection: true }).where(eq(offers.itemId, itemId));
      return { reservationId };
    },
    expected: thisDeal(200, '409 not_your_turn'),
  },
  'GET /v1/deals': { query: '?tab=pending', expected: accounts(200) },
};

// Sales, profit and expenses.
const A_CLIENT_ID = '5b0c6a5e-6f0e-4a52-9d6c-0d5c1f1f7a11';
async function addExpense({ api, sellerId }: Scene): Promise<Record<string, string>> {
  const expenseId = randomUUID();
  const expense = { id: expenseId, sellerId, spentOn: '2026-03-07', amountCents: 500 };
  await api.db.insert(expenses).values({ ...expense, note: 'Table' });
  return { expenseId };
}
const SALE_ROUTES: Record<string, Route> = {
  'POST /v1/items/{itemId}/mark-sold': {
    params: item,
    body: { clientId: A_CLIENT_ID, priceCents: 500, showId: null },
    expected: theseMembers(201),
  },
  'GET /v1/seller/pnl': { expected: owners(200) },
  'GET /v1/seller/pnl/shows': { expected: owners(200) },
  'GET /v1/seller/pnl/items': { expected: owners(200) },
  'GET /v1/seller/expenses': { expected: owners(200) },
  'POST /v1/seller/expenses': {
    body: { showId: null, spentOn: '2026-03-07', amountCents: 500, note: 'Table' },
    expected: owners(201),
  },
  'DELETE /v1/seller/expenses/{expenseId}': { params: addExpense, expected: thisOwner(204) },
};

/** A conversation of the bystander with the seller, who has the last word. */
async function addThread({ api, itemId, sellerId, bystander, owner }: Scene) {
  const threadId = randomUUID();
  const both = { itemId, sellerId, buyerId: bystander.id, about: 'A card' };
  await api.db
    .insert(threads)
    .values({ id: threadId, ...both, messageCount: 1, lastMessageAt: new Date() });
  await api.db.insert(messages).values({ threadId, senderId: owner.id, number: 1, body: 'Hello' });
  return { threadId };
}
/** For the two sides of that conversation. Nobody else must see that it exists, also no admin. */
const bothSides = (status: number): Expected => ({
  ...accounts('404 not_found'),
  buyer: status,
  staff: status,
  owner: status,
  ownerAndStaff: status, // they are staff there
});
const publicItem = async ({ api, sellerId }: Scene) => ({
  itemId: await api.addItem(sellerId, { visibility: 'live' }),
});
const ofThisSeller = (answer: string) => ({ staff: answer, owner: answer, ownerAndStaff: answer });

const MESSAGE_ROUTES: Record<string, Route> = {
  'POST /v1/threads': {
    body: async (scene) => ({ ...(await publicItem(scene)), body: 'Is it still there?' }),
    expected: { ...verified(201), ...ofThisSeller('409 own_item') },
  },
  'GET /v1/threads': { query: '?side=buying', expected: accounts(200) },
  'GET /v1/threads/{threadId}/messages': { params: addThread, expected: bothSides(200) },
  'POST /v1/threads/{threadId}/messages': {
    params: addThread,
    body: { body: 'Yes' },
    expected: {
      ...bothSides(201),
      unverified: '403 verification_required',
      unverifiedOwner: '403 verification_required',
    },
  },
  'POST /v1/blocks': { body: addThread, expected: bothSides(201) },
  'GET /v1/blocks': { expected: accounts(200) },
  'DELETE /v1/blocks/{blockId}': {
    params: async ({ api, owner, bystander }) => {
      const blockId = randomUUID();
      const people = { blockerId: owner.id, blockedId: bystander.id };
      await api.db.insert(blocks).values({ id: blockId, ...people });
      return { blockId };
    },
    expected: { ...accounts('404 not_found'), owner: 204 }, // staff cannot take back what they did
  },
  'POST /v1/reports': {
    body: async (scene) => ({ ...(await publicItem(scene)), reason: 'fake' }),
    expected: { ...accounts(201), ...ofThisSeller('409 own_content') },
  },
};

/** For what depends on the email address or the phone number, as they are now. */
const ASKS_SUPABASE = { deletedUser: '401 sign_in_required' };

/** Every route of the API. A new one fails a test until it has a row here. */
export const ROUTES: Record<string, Route> = {
  ...OFFER_ROUTES,
  ...SALE_ROUTES,
  ...MESSAGE_ROUTES,
  ...moneyRows,
  ...aftercareRows,
  ...planRows,
  ...webhookRows,
  ...bidRows,
  ...collectionRows,
  ...marketRows,
  ...newsRows,
  ...adminRows,
  ...dashboardRows,
  ...teamRows,
  ...testingRows,
  ...waitlistRows,
  'POST /v1/me': {
    body: { handle: 'new_handle', displayName: 'New', confirmedAge: businessConfig.minimumAge },
    expected: { ...everyone('409 account_exists'), ...LOCKED_OUT, ...ASKS_SUPABASE, newcomer: 201 },
  },
  'GET /v1/me': { expected: accounts(200) },
  'PATCH /v1/me': { body: { displayName: 'Renamed' }, expected: accounts(200) },
  'POST /v1/me/terms': { body: { version: '2026-12-01' }, expected: accounts(200) },
  'POST /v1/me/sign-out': { expected: { ...evenSuspended(204), ...ASKS_SUPABASE } },

  'POST /v1/seller': {
    expected: {
      ...verified(201),
      owner: '409 seller_exists',
      otherOwner: '409 seller_exists',
      ownerAndStaff: '409 seller_exists',
    },
  },
  'POST /v1/seller/onboarding': { expected: owners(200) },
  'GET /v1/seller/members': { expected: owners(200) },
  'DELETE /v1/seller/members/{userId}': {
    params: async (scene) => ({ userId: scene.staff.id }),
    expected: thisOwner(204),
  },
  'GET /v1/seller/invites': { expected: owners(200) },
  'POST /v1/seller/invites': { body: { email: 'new@example.com' }, expected: owners(201) },
  'DELETE /v1/seller/invites/{inviteId}': {
    params: async (scene) => ({ inviteId: scene.inviteId }),
    expected: thisOwner(204),
  },

  'GET /v1/invites': { expected: { ...verified(200), ...ASKS_SUPABASE } },
  'POST /v1/invites/{inviteId}/accept': {
    params: async (scene, caller) => ({
      inviteId: await scene.api.addInvite(scene.sellerId, caller?.email ?? 'nobody@example.com'),
    }),
    expected: {
      ...verified(200),
      owner: '409 already_member',
      staff: '409 already_member',
      ownerAndStaff: '409 already_member',
      ...ASKS_SUPABASE,
    },
  },

  'GET /v1/cards': { expected: everyone(200) },
  'GET /v1/cards/{cardId}': {
    params: async ({ api }) => ({ cardId: await api.addCard() }),
    expected: everyone(200),
  },

  'GET /v1/listings': { expected: everyone(200) },
  'GET /v1/listings/{itemId}': {
    params: async (scene) => ({
      itemId: await scene.api.addItem(scene.sellerId, { visibility: 'live' }),
    }),
    expected: everyone(200),
  },

  'GET /v1/items': { expected: members(200) },
  'POST /v1/items': {
    body: {
      card: { sport: 'baseball', brand: 'Topps', year: '2024', setName: 'Topps', player: 'New' },
    },
    expected: members(201),
  },
  'GET /v1/items/{itemId}': { params: item, expected: itsOwners(200) },
  'PATCH /v1/items/{itemId}': {
    params: item,
    body: { version: 1, visibility: 'next_show' },
    expected: itsOwners(200),
  },
  'DELETE /v1/items/{itemId}': { params: item, expected: itsOwners(204) },
  'GET /v1/items/{itemId}/comps': { params: item, expected: itsOwners(200) },
  'POST /v1/items/{itemId}/cert-check': {
    params: async (scene) => {
      await makeSlab(scene);
      return { itemId: scene.itemId };
    },
    expected: theseMembers(200),
  },
  'POST /v1/items/bulk': {
    body: { itemIds: ['00000000-0000-4000-8000-000000000000'], visibility: 'private' },
    expected: members(200),
  },

  'POST /v1/items/{itemId}/photos': {
    params: item,
    body: { kind: 'front', contentType: 'image/webp', bytes: 1_000 },
    expected: itsOwners(201),
  },
  'POST /v1/items/{itemId}/photos/{photoId}/uploaded': {
    params: async (scene) => ({
      itemId: scene.itemId,
      photoId: await scene.api.addPhoto(scene.itemId, { status: 'waiting', rendering: 0 }),
    }),
    body: {},
    expected: itsOwners(200),
  },
  'PATCH /v1/items/{itemId}/photos/{photoId}': {
    params: async (scene) => {
      await makeSlab(scene);
      const photoId = await scene.api.addPhoto(scene.itemId, { originalType: 'image/jpeg' });
      return { itemId: scene.itemId, photoId };
    },
    body: { corners: null },
    expected: itsOwners(200),
  },
  'POST /v1/items/{itemId}/photos/{photoId}/white': {
    params: async (scene) => {
      const corners = [
        [10, 10],
        [90, 12],
        [88, 170],
        [9, 168],
      ] as const;
      const studio = { originalType: 'image/jpeg', corners };
      return { itemId: scene.itemId, photoId: await scene.api.addPhoto(scene.itemId, studio) };
    },
    expected: itsOwners(202),
  },
  'POST /v1/items/{itemId}/photos/{photoId}/confirm': {
    params: async (scene) => {
      await makeSlab(scene);
      const checks = {
        cornerState: 'found',
        foundCorners: null,
        warnings: [],
        measured: null,
      } as const;
      const photoId = await scene.api.addPhoto(scene.itemId, {
        checks: { ...checks, warnings: [], numbers: [] },
      });
      return { itemId: scene.itemId, photoId };
    },
    body: { certNumber: '84512277' },
    expected: itsOwners(200),
  },
  'DELETE /v1/items/{itemId}/photos/{photoId}': {
    params: async (scene) => ({
      itemId: scene.itemId,
      photoId: await scene.api.addPhoto(scene.itemId),
    }),
    expected: itsOwners(204),
  },

  'POST /v1/scan/cert': {
    body: { code: 'https://www.psacard.com/cert/84512277' },
    expected: members(200),
  },
  'POST /v1/scan/upc': {
    body: { code: '887521124350' },
    expected: members(200),
  },

  'POST /v1/items/import': { body: CSV, expected: members(200) },
  'POST /v1/admin/cards/import': { body: CSV, query: '?source=List', expected: admins(200) },

  'GET /v1/shows': { expected: everyone(200) },
  'GET /v1/shows/{showId}': { params: show, expected: everyone(200) },
  'GET /v1/shows/{showId}/booths': { params: show, expected: everyone(200) },
  'GET /v1/booths/{boothId}': { params: booth, expected: everyone(200) },

  'GET /v1/seller/booths': { expected: members(200) },
  'POST /v1/shows/{showId}/booths': {
    params: show,
    body: { tableNumber: '214', dates: NEXT_DATES },
    expected: members(201),
  },
  'PATCH /v1/booths/{boothId}': {
    params: booth,
    body: { tableNumber: '215' },
    expected: theseMembers(200),
  },
  'POST /v1/booths/{boothId}/accept': {
    params: async ({ api, showId, sellerId }) => ({
      boothId: await api.addBooth(showId, sellerId, { status: 'invited' }),
    }),
    body: { dates: NEXT_DATES },
    expected: theseMembers(200),
  },
  'DELETE /v1/booths/{boothId}': { params: booth, expected: theseMembers(204) },

  'POST /v1/shows': {
    body: {
      name: 'New Show',
      venue: 'Hall',
      city: 'Dallas',
      region: 'TX',
      timeZone: 'America/Chicago',
      days: [{ date: '2099-01-10', opens: '09:00', closes: '17:00' }],
    },
    expected: admins(201),
  },
  'PATCH /v1/shows/{showId}': {
    params: show,
    body: { version: 1, name: 'New name' },
    expected: theShow(200),
  },
  'GET /v1/shows/{showId}/roster': { params: show, expected: theShow(200) },
  'POST /v1/shows/{showId}/invitations': {
    params: async (scene) => {
      const { api } = scene;
      await api.addSeller(scene.bystander);
      // The body is the same for everyone, so the invited seller has a handle that is known before.
      await api.db
        .update(users)
        .set({ handle: `old_${scene.bystander.handle.slice(-12)}` })
        .where(eq(users.handle, 'invited_seller'));
      await api.db
        .update(users)
        .set({ handle: 'invited_seller' })
        .where(eq(users.id, scene.bystander.id));
      return { showId: scene.showId };
    },
    body: { sellerHandle: 'invited_seller' },
    expected: theShow(201),
  },
  'PATCH /v1/shows/{showId}/booths/{boothId}': {
    params: booth,
    body: { decision: 'confirm' },
    expected: theShow(200),
  },

  'GET /v1/admin/users/{handle}': {
    params: async (scene) => ({ handle: scene.bystander.handle }),
    expected: admins(200),
  },
  'PATCH /v1/admin/users/{handle}': {
    params: async (scene) => ({ handle: scene.bystander.handle }),
    body: { status: 'suspended', reason: 'scam', note: 'You have sold fakes' },
    expected: admins(200),
  },
};
