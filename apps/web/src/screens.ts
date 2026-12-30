import type { ComponentType } from 'react';

/** `id` is what stands in the address: an id, or the handle of a person. */
export type Screen = ComponentType<{ id: string }>;

/**
 * Who may see a screen. anyone: also without signing in. account: signed in and with a name. suspended: the same, also
 * when the account is locked. shop: works for one. The API checks all of it again. stranger and person are for the two
 * steps of the sign-in: not signed in, and without a name. Everybody else goes on from there.
 */
export type Audience =
  | 'anyone'
  | 'stranger'
  | 'person'
  | 'account'
  | 'suspended'
  | 'shop'
  | 'owner'
  | 'admin';

export type Tab =
  | 'home'
  | 'cards'
  | 'booths'
  | 'sell'
  | 'inventory'
  | 'tables'
  | 'watching'
  /** For sellers only in the menu of a computer. On a phone it is a part of the page Watching. */
  | 'collection'
  /** For buyers only in the menu of a computer. On a phone Home has what waits. */
  | 'deals'
  /** Only for admins, and only in the menu of a computer. */
  | 'dashboard';

export interface ScreenEntry {
  path: string;
  load: () => Promise<{ default: Screen }>;
  /** For the window and the list of open tabs. It never says what is on the page. */
  title: string;
  who: Audience;
  tab?: Tab;
}

const at = (
  path: string,
  who: Audience,
  title: string,
  load: ScreenEntry['load'],
  tab?: Tab,
): ScreenEntry => ({ path, who, title, load, ...(tab && { tab }) });

/**
 * Every address of the app, the more exact one first. The service worker takes the first parts from here, so nothing in
 * this file may import a screen by itself, and no page of the website may begin with one of them.
 *
 * What needs payments is always reachable, because something can have begun before they were switched off. The screen
 * then says so. Links to it stand behind usePayments().
 */
export const SCREENS: readonly ScreenEntry[] = [
  // What everybody sees
  at('/home', 'anyone', 'Home', () => import('./screens/home/home.tsx'), 'home'),
  at('/cards', 'anyone', 'All cards', () => import('./screens/browse/all-cards.tsx'), 'cards'),
  at('/items/{id}', 'anyone', 'Card', () => import('./screens/browse/card.tsx'), 'cards'),
  at(
    '/cards/{id}',
    'anyone',
    'Copies of a card',
    () => import('./screens/browse/card-market.tsx'),
    'cards',
  ),
  at(
    '/boxes/{id}',
    'anyone',
    'Copies of a box',
    () => import('./screens/browse/box-market.tsx'),
    'cards',
  ),
  at('/shows', 'anyone', 'Show', () => import('./screens/show/show.tsx'), 'booths'),
  at('/shows/{id}', 'anyone', 'Show', () => import('./screens/show/show.tsx'), 'booths'),
  at(
    '/shows/{id}/scan',
    'anyone',
    'Scan a booth',
    () => import('./screens/show/scan-booth.tsx'),
    'booths',
  ),
  at('/booths/{id}', 'anyone', 'Booth', () => import('./screens/browse/booth.tsx'), 'booths'),
  at('/sellers/{id}', 'anyone', 'Seller', () => import('./screens/browse/seller.tsx'), 'cards'),
  // Not "sold online": the address also opens while nobody can pay online.
  at('/sold', 'anyone', 'Sold cards', () => import('./screens/browse/sold.tsx'), 'cards'),
  at(
    '/collections/{id}',
    'anyone',
    'Collection',
    () => import('./screens/collection/shown.tsx'),
    'cards',
  ),
  at(
    '/look-up',
    'anyone',
    'Look up a slab',
    () => import('./screens/capture/look-up.tsx'),
    'cards',
  ),
  at('/watching', 'account', 'Watching', () => import('./screens/browse/watching.tsx'), 'watching'),

  // The own cards that nobody can buy. Somebody without a shop has them here, and a shop has them in its inventory too.
  at(
    '/collection',
    'account',
    'My collection',
    () => import('./screens/collection/own.tsx'),
    'collection',
  ),
  at(
    '/collection/new',
    'account',
    'New card',
    () => import('./screens/collection/new-card.tsx'),
    'collection',
  ),
  at(
    '/collection/{id}',
    'account',
    'My card',
    () => import('./screens/capture/item.tsx'),
    'collection',
  ),

  // Signing in, and the account
  at('/sign-in', 'stranger', 'Sign in', () => import('./screens/people/sign-in.tsx')),
  // For our own team. In the first page there is only this line of it, see loadAll().
  at('/portal', 'anyone', 'Sign in', () => import('./screens/portal/portal.tsx')),
  at('/welcome', 'person', 'Choose your name', () => import('./screens/people/welcome.tsx')),
  at('/news', 'account', 'News', () => import('./screens/people/news.tsx')),
  at('/account', 'account', 'Your account', () => import('./screens/people/account.tsx')),
  at('/account/profile', 'account', 'My name', () => import('./screens/people/profile.tsx')),
  at('/account/blocked', 'account', 'Blocked people', () => import('./screens/people/blocked.tsx')),
  at(
    '/account/notices',
    'suspended',
    'Messages from us',
    () => import('./screens/people/notices.tsx'),
  ),
  at('/whats-new', 'anyone', 'What is new', () => import('./screens/people/whats-new.tsx')),
  at('/account/terms', 'account', 'Terms', () => import('./screens/people/terms.tsx')),
  at(
    '/admin/code',
    'admin',
    'Second step',
    () => import('./screens/people/admin-code.tsx'),
    'dashboard',
  ),

  // Selling
  at('/sell', 'account', 'Sell', () => import('./screens/capture/sell.tsx'), 'sell'),
  at('/sell/scan', 'account', 'Scan', () => import('./screens/capture/scan.tsx'), 'sell'),
  at('/sell/type', 'account', 'New card', () => import('./screens/capture/type-in.tsx'), 'sell'),
  at(
    '/sell/photo',
    'account',
    'New card',
    () => import('./screens/capture/take-picture.tsx'),
    'sell',
  ),
  at('/sell/import', 'shop', 'Add a list', () => import('./screens/shop/import.tsx'), 'sell'),
  at('/inventory', 'shop', 'Inventory', () => import('./screens/stock/inventory.tsx'), 'inventory'),
  // Not "bids", and below not "address" or "payment cards": these also open while nobody can pay online.
  at(
    '/inventory/bids',
    'shop',
    'For my cards',
    () => import('./screens/deals/bids-for-me.tsx'),
    'inventory',
  ),
  at('/inventory/{id}', 'shop', 'My card', () => import('./screens/capture/item.tsx'), 'inventory'),
  // Not only with a shop: somebody who does not work there any more still has to read what became of their sales.
  at('/waiting', 'account', 'Waiting', () => import('./screens/stock/waiting.tsx'), 'inventory'),

  // Offers, sales and messages
  at('/deals', 'account', 'Deals', () => import('./screens/deals/deals.tsx'), 'deals'),
  at('/deals/offers/{id}', 'account', 'Offer', () => import('./screens/deals/offer.tsx'), 'deals'),
  at('/deals/sales/{id}', 'account', 'Sale', () => import('./screens/deals/sale.tsx'), 'deals'),
  at(
    '/deals/messages/{id}',
    'account',
    'Messages',
    () => import('./screens/deals/conversation.tsx'),
    'deals',
  ),
  at('/account/address', 'account', 'Your account', () => import('./screens/deals/address.tsx')),
  at(
    '/account/cards',
    'account',
    'Your account',
    () => import('./screens/deals/payment-cards.tsx'),
  ),

  // The shop
  at('/seller/tables', 'shop', 'My booths', () => import('./screens/shop/tables.tsx'), 'tables'),
  at('/seller/team', 'owner', 'Team', () => import('./screens/shop/team.tsx')),
  at('/seller/money', 'owner', 'Money', () => import('./screens/shop/money.tsx')),
  at('/seller/plan', 'owner', 'Plan', () => import('./screens/shop/plan.tsx')),
  // Not "payouts", for the same reason.
  at('/seller/payouts', 'owner', 'Your shop', () => import('./screens/shop/payouts.tsx')),

  // For us. The person who runs a show opens its page too, and the API says whether they may.
  at(
    '/shows/{id}/manage',
    'account',
    'Run a show',
    () => import('./screens/admin/manage-show.tsx'),
  ),
  at('/admin', 'admin', 'Dashboard', () => import('./screens/admin/admin.tsx'), 'dashboard'),
  at(
    '/admin/reports',
    'admin',
    'Reports',
    () => import('./screens/admin/reports.tsx'),
    'dashboard',
  ),
  at(
    '/admin/reports/{id}',
    'admin',
    'Report',
    () => import('./screens/admin/report.tsx'),
    'dashboard',
  ),
  at(
    '/admin/answers',
    'admin',
    'Answers',
    () => import('./screens/admin/answers.tsx'),
    'dashboard',
  ),
  at(
    '/admin/disputes',
    'admin',
    'Problems with sales',
    () => import('./screens/admin/disputes.tsx'),
    'dashboard',
  ),
  at(
    '/admin/disputes/{id}',
    'admin',
    'Problem with a sale',
    () => import('./screens/admin/dispute.tsx'),
    'dashboard',
  ),
  at('/admin/people', 'admin', 'People', () => import('./screens/admin/people.tsx'), 'dashboard'),
  at(
    '/admin/people/{id}',
    'admin',
    'Person',
    () => import('./screens/admin/person.tsx'),
    'dashboard',
  ),
  at(
    '/admin/items/{id}',
    'admin',
    'Card of a seller',
    () => import('./screens/admin/item.tsx'),
    'dashboard',
  ),
  at(
    '/admin/cards',
    'admin',
    'Cards of the catalog',
    () => import('./screens/admin/cards.tsx'),
    'dashboard',
  ),
  at(
    '/admin/cards/{id}',
    'admin',
    'Card of the catalog',
    () => import('./screens/admin/card.tsx'),
    'dashboard',
  ),
  at(
    '/admin/waitlist',
    'admin',
    'Waitlist',
    () => import('./screens/admin/waitlist.tsx'),
    'dashboard',
  ),
  at(
    '/admin/shows/new',
    'admin',
    'New show',
    () => import('./screens/admin/new-show.tsx'),
    'dashboard',
  ),
];

const PATTERNS = SCREENS.map(({ path }) => new RegExp(`^${path.replaceAll('{id}', '([\\w-]+)')}$`));

/** The screen of an address. Nothing for an address that we do not have. */
export function findScreen(path: string): { screen: ScreenEntry; id: string } | undefined {
  const index = PATTERNS.findIndex((pattern) => pattern.test(path));
  const screen = SCREENS[index];
  return screen && { screen, id: PATTERNS[index]?.exec(path)?.[1] ?? '' };
}
