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
    version: '1.0.38',
    date: '2026-12-30',
    points: [
      'Home is the new first page for buyers: what waits for you, how the prices of your favorites have moved, and new cards.',
      'At a booth, tap “Show the seller”: the card, the booth and the price you agreed on, for as long as the hold lasts.',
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
  {
    version: '1.0.32',
    date: '2026-12-30',
    points: [
      'The app tells you before you save when it sees a shadow on your card or slab, or when a photo is too dark.',
      'Photos taken in weak light come out brighter.',
    ],
  },
  {
    version: '1.0.31',
    date: '2026-12-30',
    points: [
      'The app and the website have a new look: open and white, with your blue in place of black, round buttons and no boxes.',
      'The pictures on the website show the new app.',
    ],
  },
  {
    version: '1.0.30',
    date: '2026-12-30',
    points: [
      'Our own team can try the whole app as a test buyer or a test seller, with example cards and a show that is always on.',
      'Nobody else sees any of it.',
    ],
  },
  {
    version: '1.0.29',
    date: '2026-12-29',
    points: [
      'Our team has its own door: open /portal and sign in with Microsoft and your work email.',
      'The dashboard shows who is on your team, and you can take somebody off.',
    ],
  },
  {
    version: '1.0.28',
    date: '2026-12-29',
    points: [
      'The app says "Booth" everywhere, also on each card. Sellers find "Booths" in their menu.',
      'On a computer the booths of a show stand next to each other as boxes.',
      'The number of a booth is large, so you find it at a glance.',
    ],
  },
  {
    version: '1.0.27',
    date: '2026-12-29',
    points: [
      'Each deal in your list shows how far it is, with a green bar and its steps.',
      'The amount of a deal comes first and in bold.',
      'The names of cards are easier to read, such as "2024 Court Series Marcus Vale RC #12, PSA 10".',
    ],
  },
];
