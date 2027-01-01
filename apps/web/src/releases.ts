/** What a person notices of a version. */
export interface Release {
  /** As in version.ts, which says how it is counted. */
  version: string;
  /** The day on which it went online. */
  date: string;
  points: readonly string[];
}

/**
 * The newest one first, and only the last twelve: every phone loads them. CHANGELOG.md has the same words and all versions,
 * and a test compares the two.
 */
export const RELEASES: readonly [Release, ...Release[]] = [
  {
    version: '1.0.44',
    date: '2027-01-01',
    points: [
      '“Sold at booth” on Home now shows your cards without the grey box too, and larger.',
      'In Show mode the cards of a booth stand on one line.',
      'On Home all buttons stay where they are while the details of your cards are still loading.',
    ],
  },
  {
    version: '1.0.43',
    date: '2027-01-01',
    points: [
      'On Home, the Accept button stays where it is while the details of a card are still loading.',
      'Sealed boxes have an easier name in Deals and messages: “2024 Topps Chrome Hobby box”.',
    ],
  },
  {
    version: '1.0.42',
    date: '2027-01-01',
    points: [
      'Cards now stand by themselves on the white page, without the grey box around them.',
      'Tap the photo of a card to see all of the picture, with every edge.',
    ],
  },
  {
    version: '1.0.41',
    date: '2026-12-30',
    points: [
      'Sellers now have their own Home: your booth, today’s sales, the offers that wait for you and your last 7 days.',
      '“Sold at booth” is right there, and finds the card with a scan or by its name.',
    ],
  },
  {
    version: '1.0.40',
    date: '2026-12-30',
    points: [
      'For buyers, “Booths” is now “Show”: your list as a walk from booth to booth, and what runs out for you comes first.',
      'At a show, type the number of a booth or scan its sign to see its cards, and mark the booths you have seen.',
    ],
  },
  {
    version: '1.0.39',
    date: '2026-12-30',
    points: ['As a buyer you now start on Home when you open the app or sign in.'],
  },
  {
    version: '1.0.38',
    date: '2026-12-30',
    points: [
      'Home is the new first page for buyers: what waits for you, how the prices of your favorites have moved, and new cards.',
      'At a booth, tap “Show the seller”: the card, the booth and your price, for as long as the hold lasts.',
    ],
  },
  {
    version: '1.0.37',
    date: '2026-12-30',
    points: [
      'Testing mode comes alive: neighbors at the test show, offers that wait for you, and favorites whose price has moved.',
    ],
  },
  {
    version: '1.0.36',
    date: '2026-12-30',
    points: [
      'New button for sellers: “See the market”, on your own cards, on every card page, and after looking up a slab.',
    ],
  },
  {
    version: '1.0.35',
    date: '2026-12-30',
    points: [
      'Sellers have a new page for each card: the lowest price, your own price, and who else has it at which booth.',
      'Offers that wait for you are there too. Accept one or change your price right on the page.',
    ],
  },
  {
    version: '1.0.34',
    date: '2026-12-30',
    points: [
      'When a light covers a part of your card, the app now says so above the picture, with a button to fix it.',
    ],
  },
  {
    version: '1.0.33',
    date: '2026-12-30',
    points: [
      'A card shows how many people are watching it, from 3 people on. Never who.',
      'The want list says what others can see: how many people look for a card, from 10 people on. Never who.',
    ],
  },
];
