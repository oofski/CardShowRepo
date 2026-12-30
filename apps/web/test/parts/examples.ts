import type { Answer, ReadRoute, Route } from '../../src/api/call.ts';
import type { Entry } from '../../src/offline/entries.ts';

/** Made-up people and cards. Nobody here is real. */
type Listing = Answer<'GET /v1/listings'>['listings'][number];

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

/** A slab, drawn. */
export const photo = (from: string, to: string, label: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 550" width="360" height="550">
      <defs><linearGradient id="g" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
      <rect width="360" height="550" fill="#eceef2"/><rect x="28" y="28" width="304" height="494" rx="16" fill="#f8f9fb" stroke="#d5d9e0"/>
      <rect x="52" y="46" width="256" height="82" fill="#fff" stroke="#b91c1c" stroke-width="4"/>
      <text x="62" y="70" font="700 14px sans-serif" font-size="14" font-weight="700" font-family="sans-serif">${label}</text>
      <rect x="62" y="156" width="236" height="300" fill="url(#g)"/><circle cx="180" cy="300" r="42" fill="#eef"/><path d="M96 456c0-60 36-96 84-96s84 36 84 96z" fill="#eef"/>
    </svg>`,
  )}`;

const card = {
  id: id(1),
  sport: 'basketball' as const,
  brand: 'Panini',
  year: '2024-25',
  setName: 'Prizm',
  insertName: '',
  cardNumber: '12',
  variation: '',
  parallel: 'Silver',
  player: 'Marcus Vale',
  isAutograph: null,
  isRookie: true,
};
/** It is on. */
const show = {
  id: id(50),
  name: 'Dallas Card Show',
  startsAt: '2026-03-07T15:00:00Z',
  endsAt: '2099-03-08T23:00:00Z',
  timeZone: 'America/Chicago',
};
const at = (tableNumber: string | null): Listing['booths'] => [
  { id: id(60), tableNumber, isConfirmed: true, show },
];
const base: Listing = {
  id: id(10),
  visibility: 'live',
  card,
  sealedProduct: null,
  slab: { grader: 'PSA', grade: '10' },
  serial: null,
  price: { state: 'amount', cents: 42_000 },
  currency: 'USD',
  ships: false,
  isOnHold: false,
  seller: { handle: 'northside_cards', displayName: 'Northside Cards' },
  booths: at('214'),
  photo: null,
};
const withPhoto = (from: string, to: string, label: string): Pick<Listing, 'photo'> => {
  const drawn = photo(from, to, label);
  return { photo: { large: drawn, thumbnail: drawn, cut: null } };
};

export const listings: Listing[] = [
  { ...base, ...withPhoto('#1e3a8a', '#5b9bf5', 'MARCUS VALE') },
  {
    ...base,
    id: id(11),
    card: {
      ...card,
      player: 'Dre Holloway',
      brand: 'Topps',
      setName: 'Chrome',
      year: '2023',
      cardNumber: '7',
      parallel: 'Gold',
      isRookie: null,
      isAutograph: true,
    },
    slab: { grader: 'BGS', grade: '9.5' },
    serial: '12/50',
    price: { state: 'amount', cents: 115_000 },
    booths: at('31'),
    isOnHold: true,
    ...withPhoto('#7f1d1d', '#f59e0b', 'DRE HOLLOWAY'),
  },
  {
    ...base,
    id: id(12),
    card: {
      ...card,
      player: 'Sam Okafor',
      brand: 'Topps',
      setName: 'Topps',
      year: '2024',
      cardNumber: '181',
      parallel: '',
      isAutograph: true,
    },
    slab: null,
    price: { state: 'ask', cents: null },
    ...withPhoto('#7c2d12', '#ef8f53', 'SAM OKAFOR'),
  },
  {
    ...base,
    id: id(13),
    visibility: 'teaser',
    card: {
      ...card,
      player: 'Jalen Cross',
      brand: 'Topps',
      setName: 'Chrome UEFA Champions League',
      year: '2025',
      cardNumber: '4',
      insertName: '1989 Topps Baseball',
      parallel: 'Purple Wave',
      isRookie: null,
    },
    price: { state: 'coming_soon', cents: null },
    booths: at('Lobby'),
    ...withPhoto('#3b0764', '#a855f7', 'JALEN CROSS'),
  },
  {
    ...base,
    id: id(14),
    visibility: 'next_show',
    card: {
      ...card,
      player: 'Alexandros Papadopoulos-Montgomery Jr.',
      brand: 'Upper Deck',
      setName: 'SP Authentic Future Watch Autographs',
      insertName: 'Limited Patch Autographs',
      variation: 'Image Variation',
      parallel: 'Orange Lava Refractor',
      cardNumber: 'FWA-AP',
    },
    slab: { grader: 'CGC', grade: '9.5 Gem Mint' },
    serial: '7/25',
    price: { state: 'amount', cents: 128_999_950 },
    booths: [],
  },
  {
    ...base,
    id: id(15),
    card: null,
    slab: null,
    sealedProduct: {
      id: id(70),
      upc: null,
      sport: 'baseball',
      brand: 'Topps',
      year: '2025',
      name: 'Chrome',
      boxType: 'hobby_box',
    },
    price: { state: 'amount', cents: 28_950 },
    booths: [
      {
        id: id(61),
        tableNumber: 'A12',
        isConfirmed: false,
        show: { ...show, startsAt: '2099-01-03T15:00:00Z', endsAt: '2099-01-04T23:00:00Z' },
      },
    ],
  },
];

type Shop = Answer<'GET /v1/me'>['sellers'][number];
const shop = (role: Shop['role'], plan: Shop['plan'], displayName: string): Shop =>
  Object.assign(
    { sellerId: id(displayName.length), role, plan, payoutsEnabled: false },
    { seller: { handle: 'a_shop', displayName } },
  );

export const me: Answer<'GET /v1/me'> = {
  id: id(90),
  handle: 'northside_cards',
  displayName: 'Northside Cards',
  email: 'northside@example.com',
  phone: null,
  verificationLevel: 1,
  isAdmin: false,
  hasSecondFactor: false,
  termsAgreed: null,
  collection: null,
  sellers: [
    shop('owner', 'free', 'Northside Cards'),
    shop('staff', 'team', 'Lakeside Sports Cards and Collectibles'),
  ],
  createdAt: '2026-12-01T12:00:00Z',
};

/** A sale that this phone has not sent. */
export const saleOf = (
  userId: string,
  index: number,
  state: Entry['state'] = 'waiting',
): Entry => ({
  kind: 'sale',
  id: `sale-${index}`,
  userId,
  sellerId: id(1),
  madeAt: '2026-12-27T12:00:00Z',
  title: 'Marcus Vale',
  state,
  isUnclear: false,
  tries: 0,
  item: { itemId: id(10) },
  body: { priceCents: 38_000, showId: null, soldAt: '2026-12-27T12:00:00Z' },
});

let asked = 0;
/** Three pages. The page says how often it has asked for one. */
export async function pageOfListings(input: unknown): Promise<Answer<'GET /v1/listings'>> {
  const page = Number((input as { query?: { after?: string } }).query?.after ?? '1');
  asked += 1;
  document.documentElement.dataset['asked'] = String(asked);
  await new Promise((resolve) => setTimeout(resolve, 50));
  return {
    listings: Array.from({ length: 24 }, (_, index) => ({
      ...base,
      id: id(page * 100 + index),
      card: { ...card, player: `Card ${page}-${index}` },
    })),
    total: { count: 72, isMore: false },
    corrections: [],
    next: page < 3 ? String(page + 1) : null,
  };
}

/** What the API would answer. */
export const ANSWERS: Partial<{ [R in ReadRoute]: Answer<R> }> & Partial<Record<Route, unknown>> = {
  'GET /v1/me': me,
  'GET /v1/settings': { onlinePayments: false, minimumAge: 18, plans: [] } as never, // the parts read no more of it
  'GET /v1/notifications/count': { unread: 3, isMore: false },
  'GET /v1/deals': { deals: [], waiting: 2, waitingSales: 0, paymentProblems: 0, next: null },
  'GET /v1/follows/ids': {
    follows: [{ id: id(80), itemId: id(10), sellerHandle: null, showId: null }],
  },
  'GET /v1/cards': { cards: [{ ...card, makerCode: null, source: 'seller' }] },
  'POST /v1/follows': { id: id(81), itemId: id(11), sellerHandle: null, showId: null },
  'DELETE /v1/follows/{followId}': null,
};
