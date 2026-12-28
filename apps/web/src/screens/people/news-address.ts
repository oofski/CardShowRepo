import type { Answer } from '../../api/call.ts';

export type News = Answer<'GET /v1/notifications'>['notifications'][number];

/** What each kind of news opens. A new one does not compile before it has a line. */
const ADDRESSES: Record<News['opens']['what'], (id: string) => string> = {
  offer: (id) => `/deals/offers/${id}`,
  sale: (id) => `/deals/sales/${id}`,
  thread: (id) => `/deals/messages/${id}`,
  listing: (id) => `/items/${id}`,
  seller: (handle) => `/sellers/${handle}`,
  show: (id) => `/shows/${id}`,
  want_matches: () => '/watching?tab=wants',
  booth: () => '/seller/tables',
  invites: () => '/sell',
  seller_bids: () => '/inventory/bids',
  bids: () => '/deals',
  notice: () => '/account/notices',
};
/** They open a whole list, so they never have an id. Without one all others have gone. */
const LISTS = new Set<News['opens']['what']>(['want_matches', 'invites', 'seller_bids']);

/** Where a tap leads. undefined: there is nothing to see any more. */
export function newsAddress({ opens: { what, id } }: Pick<News, 'opens'>): string | undefined {
  return id === null && !LISTS.has(what) ? undefined : ADDRESSES[what](id ?? '');
}
