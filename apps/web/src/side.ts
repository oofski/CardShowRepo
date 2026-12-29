import type { IconName } from './parts/icons.tsx';
import type { Tab } from './screens.ts';

/** The two sides of one account. A side is what the app puts in front, and never what somebody may do. */
export type Side = 'buyer' | 'seller';

/** With a shop somebody is a seller, and without one a buyer. What they have chosen themselves goes before that. */
export const sideOf = (hasShop: boolean, chosen?: Side): Side =>
  chosen ?? (hasShop ? 'seller' : 'buyer');

/** What to keep of a choice: nothing when they would be that anyway. So whoever then opens a shop becomes a seller. */
export const toKeep = (side: Side, hasShop: boolean): Side | undefined =>
  side === sideOf(hasShop) ? undefined : side;

/** Where a side begins. Whoever sells and has no shop yet opens it there. */
export function firstPage(side: Side, hasShop: boolean): string {
  if (side === 'buyer') return '/cards';
  return hasShop ? '/inventory' : '/sell';
}

/** From the start of the app and from the person at the top of a page somebody only wants to sign in. */
const NOWHERE = ['/cards', '/account'];
/** Where somebody goes who has just got their account: to what they wanted before, or to the first page for selling. */
export const afterSignUp = (next: string, side: Side | undefined, hasShop: boolean): string =>
  side === 'seller' && NOWHERE.includes(next) ? firstPage(side, hasShop) : next;

/** What the menu has. The bar of a phone has room for five. */
const MENUS = {
  /** The web server draws this one for everybody, see Shell.tsx. */
  stranger: ['cards', 'booths', 'sell', 'watching', 'deals'],
  buyer: [
    'cards', // one on each line, so that another one takes a place with one line
    'booths',
    'watching',
    'deals',
    'collection',
  ],
  seller: ['sell', 'inventory', 'tables', 'deals', 'cards'],
  sellerWithoutShop: ['sell', 'deals', 'booths', 'watching', 'cards'],
} satisfies Record<string, Tab[]>;

const ENTRIES: Record<Tab, { label: string; icon: IconName; href: string }> = {
  cards: { label: 'Cards', icon: 'grid', href: '/cards' },
  booths: { label: 'Booths', icon: 'booth', href: '/shows' },
  sell: { label: 'Sell', icon: 'scan', href: '/sell' },
  inventory: { label: 'Inventory', icon: 'box', href: '/inventory' },
  tables: { label: 'Tables', icon: 'booth', href: '/seller/tables' },
  watching: { label: 'Watching', icon: 'heart', href: '/watching' },
  deals: { label: 'Deals', icon: 'deals', href: '/deals' },
  collection: { label: 'Collection', icon: 'collection', href: '/collection' },
  // Only for an admin. It is there on both sides.
  dashboard: { label: 'Dashboard', icon: 'chart', href: '/admin' },
};

/** `side` is missing for a stranger. */
export function menuOf(side?: Side, { hasShop = false, isAdmin = false } = {}) {
  const menu = side === 'seller' && !hasShop ? 'sellerWithoutShop' : (side ?? 'stranger');
  const five: readonly Tab[] = MENUS[menu];
  const entries = five.map((tab) => ({ tab, ...ENTRIES[tab], only: undefined }));
  // A computer has room for more than five (.only-wide). The one for admins stands apart.
  return [
    ...entries,
    ...(five.includes('collection')
      ? []
      : [{ tab: 'collection' as const, ...ENTRIES.collection, only: 'only-wide' }]),
    ...(isAdmin
      ? [{ tab: 'dashboard' as const, ...ENTRIES.dashboard, only: 'only-wide apart' }]
      : []),
  ];
}
