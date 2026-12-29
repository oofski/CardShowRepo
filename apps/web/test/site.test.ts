import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Answer } from '../src/api/call.ts';
import type { Settings } from '../src/server/public-api.ts';
import { cardsForHome, showsForHome } from '../src/site/pick.ts';
import { VERSION } from '../src/version.ts';

type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Show = Answer<'GET /v1/shows'>['shows'][number];

/** Without settings the API has never answered this server. */
const api = {
  settings: undefined as Settings | undefined,
  listings: [] as Listing[],
  shows: [] as Show[],
  asked: [] as string[],
};
vi.mock('../src/server/public-api.ts', () => ({
  presentSettings: async () => api.settings,
  lookUp: async (route: string) => {
    api.asked.push(route);
    if (api.settings === undefined) return { state: 'unknown' };
    return { state: 'found', data: { listings: api.listings, shows: api.shows } };
  },
}));
vi.mock('../src/server/legal.ts', () => ({
  readLegal: () => ({ terms: [], privacy: [] }),
  legalFolder: () => '',
}));
vi.mock('next/server', () => ({ connection: async () => {} }));

interface Numbers {
  limit: number;
  /** Of the free plan and the two that cost something. */
  feesBps: [number, number, number];
  prices: [number, number];
  processing: Settings['processing'];
  age: number;
  times: Pick<
    Settings['times'],
    | 'boothHoldMinutes'
    | 'onlineOfferMinutes'
    | 'bidMinutes'
    | 'inspectionMinutes'
    | 'notReceivedAfterMinutes'
  >;
}
function settingsWith({ limit, feesBps, prices, processing, age, times }: Numbers): Settings {
  const free = {
    plan: 'free',
    monthlyPriceCents: 0,
    publishedItemLimit: limit,
    appFeeBps: feesBps[0],
    staffLogins: false,
    profitReport: false,
    profitByShow: false,
  } as const;
  const paid = { ...free, publishedItemLimit: null, appFeeBps: feesBps[1], profitReport: true };
  const large = { ...paid, appFeeBps: feesBps[2], staffLogins: true, profitByShow: true };
  return {
    onlinePayments: false,
    minimumAge: age,
    waitlistDays: 365,
    processing,
    plans: [
      free,
      { ...paid, plan: 'seller', monthlyPriceCents: prices[0] },
      { ...large, plan: 'team', monthlyPriceCents: prices[1] },
      { ...large, plan: 'corporate', monthlyPriceCents: null },
    ],
    times: {
      boothOfferMinutes: 1,
      disputeAnswerMinutes: 1,
      ratingMinutes: 1,
      collectionOfferMinutes: 1,
      collectionHoldMinutes: 1,
      ...times,
    },
    pushKey: null,
    graderChecks: [],
  };
}
/** As in packages/config/src/business.ts. */
const REAL = settingsWith({
  limit: 50,
  feesBps: [400, 0, 0],
  prices: [3_000, 10_000],
  processing: { rateBps: 290, fixedCents: 30 },
  age: 18,
  times: {
    boothHoldMinutes: 30,
    onlineOfferMinutes: 2_880,
    bidMinutes: 2_880,
    inspectionMinutes: 2_880,
    notReceivedAfterMinutes: 10_080,
  },
});
const OTHER = settingsWith({
  limit: 73,
  feesBps: [550, 500, 0],
  prices: [3_700, 11_250],
  processing: { rateBps: 310, fixedCents: 25 },
  age: 21,
  times: {
    boothHoldMinutes: 41,
    onlineOfferMinutes: 4_320,
    bidMinutes: 7_200,
    inspectionMinutes: 2_160,
    notReceivedAfterMinutes: 14_400,
  },
});

const PAGES = ['/', '/for-sellers', '/for-buyers', '/pricing', '/sign-up'] as const;
/** Also the waitlist, which has its own tests in the browser. */
type Path = (typeof PAGES)[number] | '/waitlist';
const load = (path: Path) => {
  if (path === '/') return import('../app/page.tsx');
  if (path === '/for-sellers') return import('../app/for-sellers/page.tsx');
  if (path === '/for-buyers') return import('../app/for-buyers/page.tsx');
  if (path === '/pricing') return import('../app/pricing/page.tsx');
  if (path === '/waitlist') return import('../app/waitlist/page.tsx');
  return import('../app/sign-up/page.tsx');
};

interface State {
  website: 'coming-soon' | 'open';
  /** undefined: the API has never answered. */
  payments: boolean | undefined;
}
const STATES: State[] = (['coming-soon', 'open'] as const).flatMap((website) =>
  [false, true, undefined].map((payments) => ({ website, payments })),
);
const pagesOf = ({ website }: State) =>
  website === 'open' ? PAGES : PAGES.filter((path) => path !== '/sign-up');
const EVERYWHERE = STATES.flatMap((state) => pagesOf(state).map((path) => ({ ...state, path })));

const plain = (html: string) =>
  html
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('\u00a0', ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

interface Opened {
  html: string;
  /** What stands between two marks of a paragraph, a heading or a point of a list. */
  blocks: string[];
  /** Everything that somebody reads or hears, in the tab, in a search engine and on the page. */
  words: string;
  metadata: Metadata;
}
/** The page as Next would write it, with these answers of the API. */
async function open(
  { path, website, payments }: State & { path: Path },
  settings = REAL,
): Promise<Opened> {
  vi.resetModules(); // a web server reads its settings once
  vi.stubEnv('WEBSITE', website);
  api.settings = payments === undefined ? undefined : { ...settings, onlinePayments: payments };
  const { default: Page, generateMetadata } = await load(path);
  const [metadata, element]: [Metadata, ReactElement] = [await generateMetadata(), await Page()];
  const html = renderToStaticMarkup(element);
  const blocks = html
    .split(/<\/?(?:h[1-3]|p|li|dt|dd|div|section|nav|form)\b[^>]*>/)
    .map((part) =>
      plain(part.replaceAll(/<\/?(?:br|span|small)\b[^>]*>/g, ' ').replaceAll(/<[^>]*>/g, '')),
    )
    .filter((part) => part !== '');
  const heard = Array.from(html.matchAll(/ (?:alt|aria-label|placeholder)="([^"]*)"/g), (one) =>
    plain(one[1] ?? ''),
  );
  const { title, description } = metadata;
  const words = [JSON.stringify(title), JSON.stringify(description), ...blocks, ...heard].join(
    '\n',
  );
  return { html, blocks, words, metadata };
}

const listing = (values: Partial<Listing> = {}): Listing => ({
  id: 'an-item',
  visibility: 'live',
  card: {
    id: 'a-card',
    sport: 'football',
    brand: 'Some Brand',
    year: '2026',
    setName: 'Some Set',
    insertName: '',
    cardNumber: '27',
    variation: '',
    parallel: 'Teal',
    player: 'Sam Sample',
    isAutograph: null,
    isRookie: true,
  },
  sealedProduct: null,
  slab: null,
  serial: null,
  price: { state: 'amount', cents: 42_000 },
  currency: 'USD',
  ships: true,
  isOnHold: false,
  seller: { handle: 'zq_handle', displayName: 'Zq Displayed' },
  booths: [],
  photo: { large: 'https://photos.example.com/l', thumbnail: 'https://photos.example.com/t' },
  ...values,
});
const show = (values: Partial<Show> = {}): Show => ({
  id: 'a-show',
  name: 'Lakeport Card Show',
  venue: 'Hall 2',
  city: 'Lakeport',
  region: 'OH',
  timeZone: 'America/New_York',
  website: null,
  startsAt: '2027-01-09T14:00:00Z',
  endsAt: '2027-01-10T21:00:00Z',
  days: ['2027-01-09', '2027-01-10'].map((date) => ({
    date,
    opens: '09:00',
    closes: '16:00',
    opensAt: `${date}T14:00:00Z`,
    closesAt: `${date}T21:00:00Z`,
  })),
  isOn: false,
  isOver: false,
  isCancelled: false,
  boothCount: 1,
  ...values,
});
const atTable = (startsAt: string, isConfirmed = true): Listing['booths'] => [
  {
    id: 'a-booth',
    tableNumber: '214',
    isConfirmed,
    show: {
      id: 'a-show',
      name: 'Lakeport Card Show',
      startsAt,
      endsAt: '2027-01-10T21:00:00Z',
      timeZone: 'America/New_York',
    },
  },
];

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('APP_ENV', 'local');
  vi.stubEnv('APP_URL', 'https://cards.example.com');
  vi.stubEnv('SCREENS', 'cards items shows sign-in sell'); // from next.config.ts
  Object.assign(api, { settings: undefined, listings: [], shows: [], asked: [] });
});

const NAME = '$path, $website, with payments: $payments';
const isKnown = ({ payments }: State) => payments !== undefined;
const isOpen = ({ website }: State) => website === 'open';

/** With a card and a show, where there can be some. */
function fillShow(): void {
  api.listings = [listing()];
  api.shows = [show()];
}

const PICTURES_ARE =
  'The six cards in our pictures are our own. The buyers, shops, shows, prices and table numbers around them are made up. No player, team or company on a card or its label is a partner of ours.';

it.each(EVERYWHERE)(`says nothing that we cannot stand behind: ${NAME}`, async (where) => {
  fillShow();
  const opened = await open(where);
  expect(opened.blocks).toContain(PICTURES_ARE);
  const words = opened.words.replace(PICTURES_ARE, ''); // the one place that speaks of partners
  const never =
    /verif|authentic|genuine|guarant|trusted|\bsafe|secure|\bbest\b|largest|biggest|\breviews?\b|partner|\busers?\b|market price|\bearly\b|for free for|seamless|centrali[sz]ed|platform|ecosystem|!|undefined|\bnull\b|NaN|—/i;
  expect(never.exec(words)?.[0]).toBeUndefined();
  const others =
    /\b(?:PSA|BGS|SGC|CGC|TAG)\b|beckett|topps|donruss|panini|upper deck|leaf|ebay|fanatics|whatnot/i;
  expect(others.exec(words)?.[0]).toBeUndefined();
});

/** All that is written on the page, without what the pictures show. */
const written = ({ blocks }: Opened) => blocks.join('\n');

it.each(EVERYWHERE.filter(isKnown))(
  `has the numbers of the API, and none of its own: ${NAME}`,
  async (where) => {
    // $100 is also the price of the card in the example.
    const old =
      /(?<![\d.$])(?:50|30|18|48|7)(?!\d)|\$30\b|\$100(?! card|\.00)|\b4%|2\.9%|59 cents|\$3\.20|\$4\.00/;
    expect(old.exec(written(await open(where, OTHER)))?.[0]).toBeUndefined();
  },
);

it.each(EVERYWHERE.filter((one) => !isKnown(one)))(
  `says no number, and not that nobody can pay: ${NAME}`,
  async (where) => {
    const words = written(await open(where)).replace(`Version ${VERSION}`, '');
    expect(words).not.toMatch(/\d|nobody can pay/i);
  },
);

it.each(EVERYWHERE.filter(isOpen))(`asks nobody to wait: ${NAME}`, async (where) => {
  fillShow();
  expect((await open(where)).words).not.toMatch(
    /waitlist|coming soon\.|comes? later|planned|before we open|when it opens/i,
  );
});

it.each(EVERYWHERE.filter((one) => isOpen(one) && one.payments !== true))(
  `says no word about paying online while nobody can: ${NAME}`,
  async (where) => {
    fillShow();
    // As in payments-off.spec.ts.
    const paying =
      /\bship\w*|\bbids?\b|\bbidd\w+|\bpayouts?\b|\bpayment cards?\b|\b(?:a|per) month\b|\$(?:30|100)(?![\d,.])/i;
    expect(paying.exec((await open(where)).words)?.[0]).toBeUndefined();
  },
);

it.each(EVERYWHERE.filter((one) => !isOpen(one) && one.path !== '/pricing'))(
  `says that paying online comes later: ${NAME}`,
  async (where) => {
    const promised = (await open(where)).blocks.filter((text) =>
      /\bships?\b|shipping|\bbids?\b|pay\w* online|selling online/i.test(text),
    );
    expect(promised.length).toBeGreaterThan(0);
    expect(promised.filter((text) => !/later|when it starts/i.test(text))).toEqual([]);
  },
);

it.each(EVERYWHERE.filter((one) => !isOpen(one) && one.path !== '/pricing'))(
  `says at once that it is coming soon: ${NAME}`,
  async (where) => {
    const { html, metadata } = await open(where);
    const [, first] = /<main>(.*?)<\/section>/.exec(html) ?? [];
    expect(first).toContain('<b>Coming soon.</b>');
    expect(metadata.description).toContain('Coming soon.');
    const toPrices = Array.from(
      html.matchAll(/<a class="more-link" href="\/pricing">(.*?)<\/a>/g),
      ([, text]) => text,
    );
    expect(toPrices).toEqual(where.path === '/for-buyers' ? [] : ['See the planned prices']);
  },
);

it.each(EVERYWHERE.filter((one) => !isOpen(one) && one.path === '/pricing'))(
  `says that its prices are planned, when it has some: ${NAME}`,
  async (where) => {
    const { words } = await open(where);
    const planned = [
      'The planned prices for sellers.', // for a search engine
      'These are our planned prices for sellers. They can change before we open.',
      'Paying online comes later.',
    ];
    expect(planned.filter((one) => words.includes(one))).toEqual(isKnown(where) ? planned : []);
  },
);

describe.each(EVERYWHERE)('$path, $website, with payments: $payments', (where) => {
  const { path } = where;

  it('leads to pages that are there, and says where', async () => {
    fillShow();
    const { html } = await open(where);
    const links = Array.from(
      html.matchAll(/<a\b[^>]*? href="([^"]*)"[^>]*>(.*?)<\/a>/g),
      (one) => ({
        href: plain(one[1] ?? ''),
        text: plain((one[2] ?? '').replaceAll(/<[^>]*>/g, ' ')),
      }),
    );
    expect(links.filter(({ text }) => text === '')).toEqual([]);
    const website = ['/', '/for-sellers', '/for-buyers', '/pricing'];
    const known = isOpen(where)
      ? [...website, '/sign-up', '/sign-in', '/sign-in?next=%2Fsell', '/sell', '/cards', '/shows']
      : [...website, '/waitlist', '/waitlist#selling', '/waitlist#buying'];
    const own = path === '/' && isKnown(where) ? ['/items/an-item', '/cards?showId=a-show'] : [];
    const strange = links.filter(
      ({ href }) => ![...known, ...own, 'mailto:help@example.com'].includes(href),
    );
    expect(strange).toEqual(isOpen(where) ? [] : [{ href: '/cards', text: 'Open it here' }]);
    expect(html).not.toMatch(/ id="(?:selling|buying|shows)"/); // the waitlist and the app use them
    // The button at the top, but not to the page itself.
    const [head = ''] = html.split('</header>');
    expect(head.match(/class="button/g) ?? []).toHaveLength(path === '/sign-up' ? 0 : 1);
  });

  it('has a black button for the one thing that its reader should do', async () => {
    const asked = isOpen(where)
      ? {
          '/': ['/sign-up'], // and the search
          '/for-sellers': ['/sell', '/sell'],
          '/for-buyers': ['/cards', '/cards'],
          '/pricing': ['/sell'],
          '/sign-up': ['/sign-in'],
          '/waitlist': [],
        }
      : {
          '/': ['/waitlist', '/waitlist'],
          '/for-sellers': ['/waitlist#selling', '/waitlist#selling'],
          '/for-buyers': ['/waitlist#buying', '/waitlist#buying'],
          '/pricing': ['/waitlist#selling'],
          '/sign-up': [],
          '/waitlist': [],
        };
    const { html } = await open(where);
    const buttons = Array.from(
      html.matchAll(/<a class="button main" href="([^"]*)"/g),
      ([, href]) => href,
    );
    expect(buttons).toEqual(asked[path]);
  });

  it('is made for everybody: one title, headings in their order, and no style or script of its own', async () => {
    fillShow();
    const { html } = await open(where);
    const levels = Array.from(html.matchAll(/<h(\d)/g), (one) => Number(one[1]));
    expect(levels.filter((level) => level === 1)).toEqual([1]);
    expect(levels[0]).toBe(1);
    expect(levels.filter((level, index) => level > (levels[index - 1] ?? 1) + 1)).toEqual([]);
    expect(html).not.toMatch(/ style=|<script|<img(?![^>]* alt=")/);
  });

  it('loads only its first picture at once, and says what each of ours shows', async () => {
    fillShow();
    const { html } = await open(where);
    const pictures = Array.from(html.matchAll(/<img src="([^"]*)"[^>]*>/g), ([tag, src = '']) => ({
      src,
      isLater: tag.includes(' loading="lazy"'),
      alt: / alt="([^"]*)"/.exec(tag)?.[1],
    }));
    expect(pictures.length > 1).toBe(path !== '/sign-up');
    expect(pictures.filter(({ isLater }) => !isLater)).toEqual(pictures.slice(0, 1));
    // The row of cards has one name for all of them.
    const silent = pictures.filter(({ src, alt }) => /^\/site\/(?!tile-)/.test(src) && !alt);
    expect(silent).toEqual([]);
  });

  it('describes itself to a robot', async () => {
    vi.stubEnv('SEARCH_ENGINES', 'on');
    const { metadata } = await open(where);
    const { title, description, openGraph, alternates, robots } = metadata;
    expect(JSON.stringify(title)).toContain('Dealt Cards');
    expect(String(description).length).toBeGreaterThan(50);
    expect(String(description).length).toBeLessThan(165);
    expect(String(description)).not.toMatch(/\d/); // others keep it for years
    expect({ canonical: alternates?.canonical, picture: openGraph?.images, robots }).toEqual({
      canonical: path,
      picture: '/site/preview.jpg',
      robots: null,
    });
  });
});

describe('a test version that sends no mails', () => {
  beforeEach(() => vi.stubEnv('MAIL_CODES', 'off'));
  const OPEN = EVERYWHERE.filter((one) => isOpen(one) && one.path !== '/sign-up');

  it.each(OPEN)(`asks nobody for an email, and leads to the sign-in: ${NAME}`, async (where) => {
    fillShow();
    const { html, words } = await open(where);
    expect(words).not.toMatch(
      /sign up|(?:need an|with your|confirm your) email|we send|\bcodes? by\b/i,
    );
    expect(html).not.toContain('href="/sign-up"');
    const [head = ''] = html.split('</header>');
    expect(head.match(/<a [^>]*href="\/sign-in"[^>]*>Sign in<\/a>/g)).toHaveLength(1);
    expect(head).toContain('href="/cards"');
  });

  it('says with what somebody signs in', async () => {
    const said = async (path: Path) =>
      (await open({ path, website: 'open', payments: false })).words;
    const account =
      'One account to buy and to sell. This is a test version: you sign in with a test number and its code.';
    expect(await said('/')).toContain(account);
    expect(await said('/pricing')).toContain(account);
    expect(await said('/for-sellers')).toContain(
      'You sign in with a test number, and tap “Open my shop”.',
    );
    expect(await said('/for-buyers')).toContain('For an offer you need a free account.');
  });

  it('has no page for signing up', async () => {
    const opened = open({ path: '/sign-up', website: 'open', payments: false });
    // As Next leads somebody on.
    const error: unknown = await opened.catch((caught: unknown) => caught);
    expect((error as { digest?: string }).digest).toMatch(/^NEXT_REDIRECT;.*;\/sign-in;307/);
  });
});

describe('what the website is about', () => {
  const withoutMarks = (html: string) => plain(html.replaceAll(/<[^>]*>/g, ''));
  const headingsIn = (html: string, level: 1 | 2 | 3) =>
    Array.from(html.matchAll(new RegExp(`<h${level}\\b[^>]*>(.*?)</h${level}>`, 'g')), ([, text]) =>
      withoutMarks(text ?? ''),
    );
  const leadsIn = (html: string) =>
    Array.from(html.matchAll(/<p class="lead">(.*?)<\/p>/g), ([, text]) =>
      withoutMarks(text ?? ''),
    );

  it.each(STATES)(
    'is said at once on the home page: $website, with payments: $payments',
    async (state) => {
      const { html, metadata } = await open({ ...state, path: '/' });
      expect(headingsIn(html, 1)).toEqual(['The convenient marketplace for card shows.']);
      expect(JSON.stringify(metadata.title)).toContain('The convenient marketplace for card shows');
      const [first] = leadsIn(html);
      // The words of the founder, 2026-12-29.
      expect(first).toMatch(/^Your booth stays open before, during and after the show, /);
      expect(first).toContain('ask for the ones they want.');
      const [, steps = ''] = /<ol class="steps-large">(.*?)<\/ol>/.exec(html) ?? [];
      expect(headingsIn(steps, 3)).toEqual([
        'Before the show',
        'During the show',
        'After the show',
      ]);

      const [, four = ''] = /<ul class="four">(.*?)<\/ul>/.exec(html) ?? [];
      expect(headingsIn(four, 3)).toEqual(['Inventory', 'Deals', 'Want lists', 'Payments']);
      expect(four.match(/<p class="text">[A-Z][^<]{40,}\.<\/p>/g)).toHaveLength(4);

      expect(headingsIn(html, 2)).toEqual(
        expect.arrayContaining([
          'Your booth never closes.',
          'Buyers ask. You bring it.',
          'Find the card before you walk the floor.',
          'Every booth, every card.',
        ]),
      );
    },
  );

  const ALL = [
    ...EVERYWHERE,
    { website: 'coming-soon', payments: true, path: '/waitlist' } as const,
  ];
  it.each(ALL)(`is cards, and boxes are one small sentence: ${NAME}`, async (where) => {
    // A seller may have one, and it is only in the search.
    const box = listing({
      id: 'a-box',
      card: null,
      sealedProduct: {
        id: 'a-product',
        upc: null,
        sport: 'football',
        brand: 'Some Brand',
        year: '2026',
        name: 'Box Of Somebody',
        boxType: 'hobby_box',
      },
    });
    api.listings = [box, listing()];
    const { html, blocks, words, metadata } = await open(where);
    const large = [
      JSON.stringify(metadata.title),
      String(metadata.description),
      ...headingsIn(html, 1),
      ...headingsIn(html, 2),
      ...headingsIn(html, 3),
      ...leadsIn(html),
      ...Array.from(html.matchAll(/ alt="([^"]*)"/g), ([, alt]) => alt ?? ''),
    ];
    expect(large.length).toBeGreaterThan(4);
    expect(large.filter((text) => /\bwax\b|\bsealed\b|\bbox(?:es)?\b/i.test(text))).toEqual([]);
    expect(words).not.toMatch(/\bwax\b|Box Of Somebody/i);
    const small = blocks.filter((text) => /\bsealed\b/i.test(text));
    expect(small).toHaveLength(where.path === '/for-sellers' ? 1 : 0);
  });

  it('is said without the brand of another company', () => {
    // So the name is not written here either, only its hash.
    const NAME_HASH = '2037b786297d42913bf3ed69cfac52fbd3d50c329b7ae51c8f25f399959efb0b';
    const isName = (word: string) =>
      createHash('sha256').update(word.slice(0, 9)).digest('hex') === NAME_HASH;
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const files = ['apps/web/app', 'apps/web/src', 'apps/web/test', 'test/app', 'docs']
      .flatMap((folder) => readdirSync(root + folder, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.(?:tsx?|css|js|md)$/.test(entry.name))
      .map(({ parentPath, name }) => `${parentPath}/${name}`)
      .concat(`${root}README.md`)
      .filter((file) => file !== `${root}docs/PRD.md`); // it belongs to the founder, and is older than this rule
    expect(files.length).toBeGreaterThan(200);
    const named = files.filter((file) => {
      const all =
        readFileSync(file, 'utf8')
          .toLowerCase()
          .match(/[a-z]+/g) ?? [];
      const words = new Set(all.flatMap((word, index) => [word, `${word}${all[index + 1] ?? ''}`]));
      return [...words].some((word) => (word.length === 9 || word.length === 10) && isName(word));
    });
    expect(named).toEqual([]);
  });
});

describe('the prices', () => {
  /** Name and points of each plan. */
  const plansIn = (html: string) =>
    Array.from(
      html.matchAll(/<li class="plan"><h3>(.*?)<\/h3><ul>(.*?)<\/ul><\/li>/g),
      ([, name = '', points = '']) => [
        plain(name.replaceAll(/<[^>]*>/g, '')),
        ...points
          .split('</li>')
          .slice(0, -1)
          .map((one) => plain(one.replaceAll(/<[^>]*>/g, ''))),
      ],
    );
  const pricing = (website: State['website'], payments: boolean, settings = REAL) =>
    open({ path: '/pricing', website, payments }, settings);
  const FREE_FEE = 'Online sales: 4%, or the card processing cost if that is higher';
  const PAID_FEE = 'Online sales: card processing only';

  it('are those of the founder, word for word, while they are planned', async () => {
    for (const payments of [false, true]) {
      expect(plansIn((await pricing('coming-soon', payments)).html)).toEqual([
        ['Free', '50 published cards Add as many more as you like', FREE_FEE],
        [
          '$30 a month',
          'Unlimited publishing',
          'Bulk scan',
          'Profit tracking',
          'Comps What cards sold for on Dealt Cards',
          PAID_FEE,
        ],
        [
          '$100 a month',
          'All of the $30 plan',
          'Team logins',
          'Profit by show',
          'Export',
          PAID_FEE,
        ],
        ['Corporate', 'Contact us at help@example.com'],
      ]);
    }
  });

  it('only name what the software does, once people can buy a plan', async () => {
    expect(plansIn((await pricing('open', true)).html)).toEqual([
      ['Free', '50 published cards', FREE_FEE],
      ['$30 a month', 'Unlimited publishing', 'Profit tracking', PAID_FEE],
      [
        '$100 a month',
        'Unlimited publishing',
        'Profit tracking',
        'Profit by show',
        'Team logins',
        PAID_FEE,
      ],
      ['Corporate', 'Contact us at help@example.com'],
    ]);
  });

  it('are none while nobody can pay online', async () => {
    const { html, blocks } = await pricing('open', false);
    expect(plansIn(html).map(([name]) => name)).toEqual(['Buyers free', 'Sellers free']);
    expect(blocks.join('\n')).not.toMatch(/\$|%/);
  });

  it('come with a sum that is right to the cent', async () => {
    for (const website of ['coming-soon', 'open'] as const) {
      const { words } = await pricing(website, true);
      expect(words).toContain(
        'At your booth The buyer pays you directly, on every plan\nNo fee you get $100.00',
      );
      expect(words).toContain('Online, Free plan 4% of the price\n$4.00 you get $96.00');
      expect(words).toContain(
        'Online, $30 and $100 plan Card processing only\n$3.20 you get $96.80',
      );
      expect(words).toContain(
        'payment: 2.9% of what the buyer pays, plus 30 cents. On a $10 card that is 59 cents. It is more than 4%, so on the Free plan you also pay 59 cents.',
      );
    }
    const { words } = await pricing('open', true, OTHER);
    expect(words).toContain('Online, Free plan 5.5% of the price\n$5.50 you get $94.50');
    // The two plans that cost something need not have the same fee.
    expect(words).toContain('Online, $37 plan 5% of the price\n$5.00 you get $95.00');
    expect(words).toContain('Online, $112.50 plan Card processing only\n$3.35 you get $96.65');
    expect(words).toContain('On a $10 card that is 56 cents. It is more than 5.5%, so');
  });

  it('never say that processing costs more than our fee when it does not', async () => {
    // On a $10 card our fee is 40 cents. Processing costs less, or exactly the same.
    for (const processing of [
      { rateBps: 290, fixedCents: 0 },
      { rateBps: 300, fixedCents: 10 },
    ]) {
      const { words } = await pricing('open', true, { ...REAL, processing });
      expect(words).toContain(`of what the buyer pays, plus ${processing.fixedCents} cents.`);
      expect(words).not.toContain('It is more than');
    }
    // And the other way round, our fee can be so low that nobody ever pays it.
    const low = { ...REAL, plans: REAL.plans.map((plan) => ({ ...plan, appFeeBps: 100 })) };
    expect((await pricing('open', true, low)).words).toContain(
      'Online, Free plan Card processing only\n$3.20 you get $96.80',
    );
  });
});

describe('the numbers in the sentences', () => {
  it.each(['coming-soon', 'open'] as const)('are those of the settings: %s', async (website) => {
    const said = async (path: Path, payments = true) =>
      (await open({ path, website, payments }, OTHER)).words;
    expect(await said('/')).toContain('Show 73 cards for free.');
    expect(await said('/for-sellers')).toContain('the card is held for 41 minutes, and');
    expect(await said('/for-sellers')).toContain(
      'The $37 plan shows your profit. The $112.50 plan also shows it for each show.',
    );
    expect(await said('/for-buyers')).toContain('held for you for 41 minutes.');
    expect(await said('/for-buyers')).toContain('You have to be 21 or older.');
    // Whoever decides here to show a collection reads that others can make offers for it.
    expect(await said('/for-buyers')).toContain(
      'It shows no price. People can make you an offer, and you can switch that off.',
    );
    if (website === 'coming-soon') return;
    expect(await said('/for-sellers')).toContain('and show 73 of them for free.');
    expect(await said('/for-sellers')).toContain('after the buyer has had 36 hours to look');
    expect(await said('/for-buyers')).toContain(
      'Sellers have 3 days to answer an offer, and 5 days to answer a bid.',
    );
    const real = await open({ path: '/for-buyers', website, payments: true });
    expect(real.words).toContain('Sellers have 48 hours to answer. Nothing');
    expect(await said('/for-buyers')).toContain('Tell us within 36 hours after it has arrived');
    expect(await said('/for-buyers')).toContain('from 10 days after it was sent.');
    expect(await said('/sign-up')).toContain('You have to be 21 or older.');
    expect(await said('/for-sellers', false)).not.toContain('plan');
    expect(await said('/pricing', false)).toContain('Do you want to show more than 73 cards?');
  });

  it('have our name from the settings too', async () => {
    vi.stubEnv('APP_NAME', 'Card Hall');
    for (const where of EVERYWHERE) {
      const { words } = await open(where);
      expect(words).not.toContain('Dealt Cards');
      expect(words).toContain('Card Hall');
    }
  });
});

describe('the home page', () => {
  const home = (payments: boolean | undefined = false) =>
    open({ path: '/', website: 'open', payments });

  it('asks for cards and shows only when it is open', async () => {
    await open({ path: '/', website: 'coming-soon', payments: true });
    expect(api.asked).toEqual([]);
    await home();
    expect(api.asked).toEqual(['GET /v1/listings', 'GET /v1/shows']);
  });

  it('leaves out what it does not have', async () => {
    for (const payments of [false, undefined]) {
      const { words } = await home(payments);
      expect(words).not.toMatch(/Cards from sellers|Next show|On now/);
    }
    api.shows = [show()];
    expect((await home()).words).toContain('Next show Lakeport Card Show');
    expect((await home()).words).not.toContain('Cards from sellers');
  });

  it('says nothing of a seller, and keeps cards out of search engines', async () => {
    api.listings = [listing({ booths: atTable('2027-01-09T14:00:00Z') })];
    const { html, metadata } = await home();
    expect(html).toContain('Sam Sample');
    expect(html).toMatch(/<ul class="grid" data-nosnippet="true">/);
    expect(html + JSON.stringify(metadata)).not.toMatch(/zq_handle|Zq Displayed/i);
  });

  it('says at which show a table is, because two can be on', async () => {
    const whereIn = async (values: Partial<Listing>, payments = false) => {
      api.listings = [listing(values)];
      const [, where = ''] =
        /<p class="where">.*?<\/svg>(.*?)<\/p>/.exec((await home(payments)).html) ?? [];
      return where;
    };
    const past = '2020-01-09T14:00:00Z';
    const future = '2999-01-09T14:00:00Z';
    expect(await whereIn({ booths: atTable(past) })).toBe('Table 214 · Lakeport Card Show');
    expect(await whereIn({ booths: atTable(future) })).toBe(
      'Lakeport Card Show, Jan 9 · Table 214',
    );
    const [booth] = atTable(past);
    const unknown = booth ? [{ ...booth, tableNumber: null }] : [];
    expect(await whereIn({ booths: unknown })).toBe('At Lakeport Card Show, table not known yet');
    expect(await whereIn({ booths: [] })).toBe('Ask the seller where to see it');
    expect(await whereIn({ booths: [] }, true)).toBe('Ships');
    // The show stands next to its table, and not behind what comes after that.
    expect(await whereIn({ booths: atTable(past) }, true)).toBe(
      'Table 214 · Lakeport Card Show · Ships',
    );
    expect(await whereIn({ booths: atTable(future) }, true)).toBe(
      'Lakeport Card Show, Jan 9 · Table 214 · Ships',
    );
    expect(await whereIn({ booths: unknown }, true)).toBe(
      'At Lakeport Card Show, table not known yet · Ships',
    );
    // A place can have the name with which that of the show begins.
    const lake = (startsAt: string) =>
      atTable(startsAt).map((one) => ({ ...one, tableNumber: 'Lakeport' }));
    expect(await whereIn({ booths: lake(past) })).toBe('Lakeport · Lakeport Card Show');
    expect(await whereIn({ booths: lake(future) })).toBe('Lakeport Card Show, Jan 9 · Lakeport');
  });

  it('has a row for each of two shows that are on', async () => {
    api.shows = [
      show({ id: 'one', isOn: true }),
      show({ id: 'two', name: 'Dallas Card Show', isOn: true }),
      show({ id: 'three' }),
    ];
    const { html } = await home();
    expect(html.match(/href="\/cards\?showId=\w+"/g)).toEqual([
      'href="/cards?showId=one"',
      'href="/cards?showId=two"',
    ]);
    expect(html).toContain('On now');
    expect(html).not.toContain('Next show');
  });
});

describe('what the home page takes', () => {
  const idsOf = (all: readonly { id: string }[]) => all.map(({ id }) => id);
  const of = (id: string, handle: string, values: Partial<Listing> = {}) =>
    listing({ id, seller: { handle, displayName: handle }, ...values });

  it('is a card with a photo and a price that nobody else holds', () => {
    const good = of('good', 'a');
    const chosen = cardsForHome([
      of('no photo', 'b', { photo: null }),
      of('ask', 'c', { price: { state: 'ask', cents: null } }),
      of('teaser', 'd', { price: { state: 'coming_soon', cents: null } }),
      of('held', 'e', { isOnHold: true }),
      good,
    ]);
    expect(chosen).toEqual([good]);
  });

  it('is first what stands at a confirmed table, and two of each seller while others have some', () => {
    const chosen = cardsForHome([
      of('1', 'large'),
      of('2', 'large'),
      of('3', 'large'),
      of('4', 'said only', { booths: atTable('2027-01-09T14:00:00Z', false) }),
      of('5', 'sure', { booths: atTable('2027-01-09T14:00:00Z') }),
    ]);
    expect(idsOf(chosen)).toEqual(['5', '1', '2', '4', '3']);
    const many = Array.from({ length: 48 }, (_, index) => of(String(index), 'large'));
    expect(cardsForHome(many)).toHaveLength(8);
    expect(cardsForHome([])).toEqual([]);
  });

  it('is what is on now, two at most, or else the next show', () => {
    const next = show({ id: 'next' });
    const cancelled = show({ id: 'cancelled', isCancelled: true, isOn: true });
    const over = show({ id: 'over', isOver: true });
    const on = ['1', '2', '3'].map((id) => show({ id, isOn: true }));
    expect(idsOf(showsForHome([cancelled, over, next, show({ id: 'later' })]))).toEqual(['next']);
    expect(idsOf(showsForHome([cancelled, ...on, next]))).toEqual(['1', '2']);
    expect(showsForHome([cancelled])).toEqual([]);
  });
});

describe('the pictures', () => {
  const FOLDER = new URL('../public/site/', import.meta.url);
  const WAITLIST = { website: 'coming-soon', payments: undefined, path: '/waitlist' } as const;

  it.each([...EVERYWHERE, WAITLIST])(
    `show cards that are there, so no word speaks of an invented one or of one from 1888: ${NAME}`,
    async (where) => {
      const { html, words } = await open(where);
      // Those that were in the pictures until 2026-12-29: players, sets, teams, where the oldest came from, and drawn backs.
      const gone =
        /vantine|castlebay|arkenberg|okondra|marren|tamarack|larkfield|first light|split second|golden hour|sunday paper|cold front|harbor city|pine lake|elder bay|mill river|copper falls|tidewater|1888|metropolitan|museum|public domain|morrell|james ryan|getzin|g(?:eo|\.).{0,4} miller|slocum|ewing|sears|t\. ?ray|paulsen|fogarty|face down/i;
      expect(gone.exec(words)?.[0]).toBeUndefined();
      expect(gone.exec(html)?.[0]).toBeUndefined();
    },
  );

  /** A photo says where and when it was made, and with which phone. */
  it('keep nothing else in their file', async () => {
    const root = fileURLToPath(new URL('../public/', import.meta.url));
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) =>
      /\.\w+$/.test(name),
    );
    expect(files.length).toBeGreaterThan(50);
    const kept: string[] = [];
    for (const name of files) {
      const { exif, xmp, iptc, tifftagPhotoshop, comments } = await sharp(root + name).metadata();
      if (exif ?? xmp ?? iptc ?? tifftagPhotoshop ?? comments) kept.push(name);
    }
    expect(kept).toEqual([]);
  });

  /** Whoever exchanges a picture sees here what does not fit. */
  it('are all there, in the size that their name says and in the shape that the page expects', async () => {
    const pages = ['<picture><img src="/site/preview.jpg" width="1200" height="630"></picture>'];
    for (const where of EVERYWHERE) pages.push((await open(where)).html);
    /** Width through height. The cut for wide windows has a shape of its own, which site.css knows. */
    const shapes = new Map<string, number | undefined>();
    for (const [picture] of pages.join('').matchAll(/<picture.*?<\/picture>/g)) {
      const [, width, height] = / width="(\d+)" height="(\d+)"/.exec(picture) ?? [];
      for (const [name] of picture.matchAll(/(?<=\/site\/)[\w-]+\.\w+/g)) {
        shapes.set(name, name.includes('-wide-') ? undefined : Number(width) / Number(height));
      }
    }
    expect([...shapes.keys()].toSorted()).toEqual(readdirSync(FOLDER).toSorted());

    const wrong: string[] = [];
    for (const [name, shape] of shapes) {
      const { width, height } = await sharp(fileURLToPath(new URL(name, FOLDER))).metadata();
      const isNamed = name === 'preview.jpg' || name.includes(`-${width}.`);
      const fits = shape === undefined || Math.abs(width / height / shape - 1) < 0.02;
      if (!isNamed || !fits) wrong.push(`${name} is ${width} x ${height}`);
    }
    expect(wrong).toEqual([]);
  });
});
