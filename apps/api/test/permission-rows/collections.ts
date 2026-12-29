import { items, sellerAccounts, users } from '@app/db';
import { eq } from 'drizzle-orm';

import {
  accounts,
  type Caller,
  everyone,
  type Route,
  type Scene,
  verified,
} from '../permission-table.ts';

/** Puts the private item of the scene into the collection of its owner. */
async function fill({ api, itemId }: Scene): Promise<void> {
  await api.db.update(items).set({ inCollectionSince: new Date() }).where(eq(items.id, itemId));
}

/** Gives the caller a collection with a card, when they have an account. */
async function ofCaller(scene: Scene, caller: Caller): Promise<Record<string, string>> {
  const { api } = scene;
  const [user] = await api.db
    .select()
    .from(users)
    .where(eq(users.id, caller?.id ?? scene.owner.id));
  if (caller === undefined || user === undefined) return {};
  const [known] = await api.db
    .select()
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, user.id));
  const sellerId = known?.id ?? (await api.addSeller(user, { isShop: false }));
  await api.addItem(sellerId, { inCollectionSince: new Date() });
  return {};
}

export const rows: Record<string, Route> = {
  'GET /v1/collections/{handle}': {
    params: async (scene) => {
      await fill(scene);
      const shown = { collectionShownAt: new Date() };
      await scene.api.db.update(users).set(shown).where(eq(users.id, scene.owner.id));
      return { handle: scene.owner.handle };
    },
    expected: everyone(200),
  },
  // One's own, whoever asks. Nobody can name somebody else's.
  'GET /v1/me/collection': { params: ofCaller, expected: accounts(200) },
  'POST /v1/me/collection': {
    body: {
      card: { sport: 'baseball', brand: 'Topps', year: '2024', setName: 'Topps', player: 'New' },
    },
    expected: verified(201),
  },
  'PATCH /v1/me/collection': {
    params: ofCaller,
    body: { takesOffers: false },
    expected: accounts(200),
  },
  // The collection is that of the owner, so staff have no say.
  'PATCH /v1/me/collection/cards/{itemId}': {
    params: async (scene) => {
      await fill(scene);
      return { itemId: scene.itemId };
    },
    body: { takesOffers: false },
    expected: { ...accounts('404 not_found'), owner: 200 },
  },
  'POST /v1/me/collection/show': { params: ofCaller, expected: verified(200) },
  'POST /v1/me/collection/hide': { params: ofCaller, expected: accounts(200) },
};
