import type { ReadRoute } from './call.ts';

/** What shows the own cards to their seller and to others, and what comes of them. For `refresh`, see useSend(). */
export const ABOUT_ITEMS = [
  'GET /v1/boxes/{boxId}/market',
  'GET /v1/cards/{cardId}/market',
  'GET /v1/collections/{handle}',
  'GET /v1/deals', // offers end when a card is taken down, sold, or costs less than they are
  'GET /v1/follows',
  'GET /v1/items/{itemId}',
  'GET /v1/items/{itemId}/comps',
  'GET /v1/listings',
  'GET /v1/listings/{itemId}',
  'GET /v1/me/collection',
  'GET /v1/offers/{offerId}',
  'GET /v1/seller/bids',
  'GET /v1/seller/pnl',
  'GET /v1/seller/pnl/items',
  'GET /v1/seller/pnl/shows',
  'GET /v1/seller/sold-lately',
  'GET /v1/subscriptions',
] as const satisfies ReadRoute[];

/** The same after a sale has begun, has ended or was called off. */
export const ABOUT_SALES = [
  ...ABOUT_ITEMS,
  'GET /v1/sales',
  'GET /v1/sales/{saleId}',
] as const satisfies ReadRoute[];
