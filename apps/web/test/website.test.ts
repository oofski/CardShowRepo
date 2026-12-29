import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Description } from '../src/server/describe.ts';
import type { Settings } from '../src/server/public-api.ts';

/** What the API says of itself, or nothing when it has never answered. */
let settings: Settings | undefined;
vi.mock('../src/server/public-api.ts', () => ({ presentSettings: async () => settings }));

const legal = { terms: [] as string[], privacy: [] as string[] };
vi.mock('../src/server/legal.ts', () => ({ readLegal: () => legal, legalFolder: () => '' }));

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv('APP_ENV', 'local');
  vi.stubEnv('APP_URL', 'https://cards.example.com');
  vi.stubEnv('APP_NAME', 'Card Hall');
  vi.stubEnv('SUPPORT_EMAIL', 'ask@example.com');
  vi.stubEnv('SCREENS', 'cards shows'); // from next.config.ts
  Object.assign(legal, { terms: [], privacy: [] });
});

describe('what the pages of the website know', () => {
  const free = {
    plan: 'free',
    monthlyPriceCents: 0,
    publishedItemLimit: 73,
    appFeeBps: 400,
    staffLogins: false,
    profitReport: false,
    profitByShow: false,
  } as const;
  const times = {
    boothOfferMinutes: 30,
    boothHoldMinutes: 41,
    onlineOfferMinutes: 2_880,
    bidMinutes: 2_880,
    inspectionMinutes: 2_880,
    notReceivedAfterMinutes: 14_400,
    disputeAnswerMinutes: 4_320,
    ratingMinutes: 43_200,
    collectionOfferMinutes: 2_880,
    collectionHoldMinutes: 10_080,
  };
  const processing = { rateBps: 310, fixedCents: 25 };
  const known = async () => (await import('../src/server/website.ts')).known();

  it.each([false, true])('is what the API says, with payments: %s', async (onlinePayments) => {
    settings = {
      onlinePayments,
      minimumAge: 21,
      waitlistDays: 365,
      plans: [free],
      times,
      processing,
      pushKey: null,
      graderChecks: [],
    };
    expect(await known()).toEqual({
      appName: 'Card Hall',
      supportEmail: 'ask@example.com',
      isOpen: false,
      hasMailCodes: true,
      hasTerms: false,
      hasPrivacy: false,
      payments: onlinePayments,
      minimumAge: 21,
      times,
      processing,
      plans: [free],
    });
  });

  it('is not that nobody can pay, when the API has never answered', async () => {
    settings = undefined;
    expect(await known()).toEqual({
      appName: 'Card Hall',
      supportEmail: 'ask@example.com',
      isOpen: false,
      hasMailCodes: true,
      hasTerms: false,
      hasPrivacy: false,
      payments: undefined,
      minimumAge: undefined,
      times: undefined,
      processing: undefined,
      plans: [],
    });
  });

  it('is open when somebody says so', async () => {
    vi.stubEnv('WEBSITE', 'open');
    expect(await known()).toMatchObject({ isOpen: true });
  });

  it('sends no codes when somebody says so', async () => {
    vi.stubEnv('MAIL_CODES', 'off');
    expect(await known()).toMatchObject({ hasMailCodes: false });
  });

  it('has a page of the lawyer as soon as one is announced', async () => {
    legal.terms = ['2999-01-01'];
    expect(await known()).toMatchObject({ hasTerms: true, hasPrivacy: false });
  });
});

describe('what others show of a page', () => {
  const card = {
    path: '/cards/an-id',
    title: '2024 Prizm Marcus Vale',
    description: 'Copies of it',
    picture: 'https://storage.example.com/photo.webp?token=1',
    isIndexed: true,
  };
  const describePage = async (page: Description) =>
    (await import('../src/server/describe.ts')).describe(page);

  it('is its title with our name, its own address and its picture', async () => {
    expect(await describePage(card)).toEqual({
      title: '2024 Prizm Marcus Vale · Card Hall',
      description: 'Copies of it',
      alternates: { canonical: '/cards/an-id' },
      openGraph: {
        siteName: 'Card Hall',
        type: 'website',
        title: '2024 Prizm Marcus Vale', // a chat shows the name next to it
        description: 'Copies of it',
        url: '/cards/an-id',
        images: 'https://storage.example.com/photo.webp?token=1',
      },
      twitter: { card: 'summary' },
      robots: { index: false },
    });
  });

  it('is the icon without a picture, and on the home page our name first', async () => {
    const { picture: _, ...rest } = card;
    const found = await describePage({ ...rest, path: '/', title: 'sports cards' });
    expect(found).toMatchObject({
      title: 'Card Hall: sports cards',
      openGraph: { title: 'Card Hall: sports cards', images: '/icons/icon-512.png' },
    });
  });

  // Search engines, the website, the page, and whether the page itself says that it may stand there.
  it.each([
    ['on', 'open', '/pricing', true, true],
    ['on', 'open', '/cards/an-id', true, true],
    ['on', 'open', '/shows', true, true],
    ['on', 'open', '/cards/an-id', false, false],
    ['on', 'coming-soon', '/', true, true],
    ['on', 'coming-soon', '/for-sellers', true, true],
    ['on', 'coming-soon', '/for-sellers', false, false],
    // Nobody is to come to the app from a search engine yet.
    ['on', 'coming-soon', '/cards/an-id', true, false],
    ['on', 'coming-soon', '/shows', true, false],
    ['off', 'open', '/pricing', true, false],
    ['off', 'coming-soon', '/', true, false],
  ])('with %s and %s %s, %s: may be found is %s', async (search, website, path, isIndexed, may) => {
    vi.stubEnv('SEARCH_ENGINES', search);
    vi.stubEnv('WEBSITE', website);
    const { robots } = await describePage({ ...card, path, isIndexed });
    expect(robots).toEqual(may ? null : { index: false });
  });
});
