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
  return side === 'buyer' || hasShop ? '/home' : '/sell';
}

/** From the start of the app and from the person at the top of a page somebody only wants to sign in. */
const NOWHERE = ['/home', '/cards', '/account'];
/** Where somebody goes who has just got their account: to what they wanted before, or to where their side begins. */
export const afterSignUp = (next: string, side: Side | undefined, hasShop: boolean): string =>
  side !== undefined && NOWHERE.includes(next) ? firstPage(side, hasShop) : next;

/** Where the app opens from its icon, and where a sign-in leads that is on the way to nothing else. */
const STARTS = ['/home', '/cards'];
/** The same for whoever has been here before. Whoever sells and has no shop yet stays at All cards, but has no Home. */
export const startOf = (path: string, side: Side | undefined, hasShop: boolean): string =>
  STARTS.includes(path) && side && (side === 'buyer' || hasShop || path === '/home')
    ? firstPage(side, hasShop)
    : path;

/** What the menu has. The bar of a phone has room for five. */
const MENUS = {
  /** The web server draws this one for everybody, see Shell.tsx. */
  stranger: ['home', 'cards', 'booths', 'sell', 'watching'],
  /** What waits is on the first page, so a phone has no place for the deals. On a computer they are in it, see below. */
  buyer: ['home', 'cards', 'booths', 'watching', 'collection'],
  /** All that is on the page Sell is one tap away from Home. */
  seller: ['home', 'inventory', 'tables', 'deals', 'cards'],
  sellerWithoutShop: ['sell', 'deals', 'booths', 'watching', 'cards'],
} satisfies Record<string, Tab[]>;

const ENTRIES: Record<Tab, { label: string; icon: IconName; href: string }> = {
  home: { label: 'Home', icon: 'home', href: '/home' },
  cards: { label: 'Cards', icon: 'grid', href: '/cards' },
  booths: { label: 'Booths', icon: 'booth', href: '/shows' },
  sell: { label: 'Sell', icon: 'scan', href: '/sell' },
  inventory: { label: 'Inventory', icon: 'box', href: '/inventory' },
  tables: { label: 'Booths', icon: 'booth', href: '/seller/tables' },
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
  // A computer has room for more than five (.only-wide). The one for admins stands apart.
  const wide = (tab: Tab) => ({ tab, ...ENTRIES[tab], only: 'only-wide' });
  const entries = five.map((tab) => ({ tab, ...ENTRIES[tab], only: undefined }));
  const more =
    menu === 'buyer' ? [...entries.slice(0, 4), wide('deals'), ...entries.slice(4)] : entries;
  return [
    ...more,
    ...(menu === 'stranger' || five.includes('collection') ? [] : [wide('collection')]),
    ...(isAdmin
      ? [{ tab: 'dashboard' as const, ...ENTRIES.dashboard, only: 'only-wide apart' }]
      : []),
  ];
}
