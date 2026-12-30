import { randomUUID } from 'node:crypto';

import { sealedProducts } from '@app/db';

import { accounts, everyone, type Route, type Scene } from '../permission-table.ts';

const card = async ({ api }: Scene) => ({ cardId: await api.addCard() });
const box = async ({ api }: Scene) => {
  const boxId = randomUUID();
  await api.db.insert(sealedProducts).values({
    id: boxId,
    sport: 'baseball',
    brand: 'Topps',
    year: '2024',
    name: 'Chrome',
    boxType: 'blaster',
    searchWords: [],
    source: 'test list',
  });
  return { boxId };
};

export const rows: Record<string, Route> = {
  'GET /v1/cards/{cardId}/market': { params: card, expected: everyone(200) },
  'GET /v1/boxes/{boxId}/market': { params: box, expected: everyone(200) },
  'GET /v1/cards/{cardId}/comps': { params: card, expected: everyone(200) },
  'GET /v1/cards/{cardId}/sales-history': {
    params: card,
    query: '?range=30d&raw=true',
    expected: everyone(200),
  },
  'GET /v1/boxes/{boxId}/sales-history': {
    params: box,
    query: '?range=30d',
    expected: everyone(200),
  },
  'GET /v1/feed': { expected: everyone(200) },
  'GET /v1/sitemap': { expected: everyone(200) },
  'GET /v1/cards/wanted': { expected: everyone(200) },
  'PATCH /v1/sales/{saleId}': {
    params: async ({ api, sellerId, bystander }) => {
      const itemId = await api.addItem(sellerId, { visibility: 'live' });
      const { saleId } = await api.addOnlineSale(itemId, { buyerId: bystander.id });
      return { saleId };
    },
    body: { isAnonymous: false },
    // Also for the seller and an admin.
    expected: { ...accounts('404 not_found'), buyer: 200 },
  },
};
