/** What a person notices of a version. */
export interface Release {
  /** As in version.ts, which says how it is counted. */
  version: string;
  /** The day on which it went online. */
  date: string;
  points: readonly string[];
}

/** The newest one first. CHANGELOG.md has the same words, and a test compares the two. */
export const RELEASES: readonly [Release, ...Release[]] = [
  {
    version: '1.0.4',
    date: '2026-12-29',
    points: [
      'My collection: keep your cards with clean studio pictures. You need no shop for it.',
      'Show your collection to everyone with one button, send the link to friends, and hide it again whenever you want.',
      'It shows no price, nobody sees what you paid, and nobody can buy a card there.',
      'You want to sell one of these cards? Open a shop, and your collection comes along.',
      'Sellers can show cards of their inventory in their collection too.',
    ],
  },
  {
    version: '1.0.3',
    date: '2026-12-29',
    points: [
      'For the owner: a dashboard with new people, shops, cards, offers and sales of the last 7, 30 or 90 days.',
      'It also shows whether everything is running, and what waits for a person.',
      'The owner can write down what should be different, on phones, on computers or on both, and sees how far it is.',
      'On a computer the dashboard has its own place in the menu.',
    ],
  },
  {
    version: '1.0.2',
    date: '2026-12-29',
    points: [
      'Sell any card, graded or not: take a picture, and it becomes a clean studio picture.',
      'You see the finished picture before you save it. You can turn it and move its corners.',
      'A graded card needs its grade, but its number can be left out.',
      'On a computer the menu is on the left, and the page beside it.',
      'The version is on every page of the website, in the menu on a computer, and in your account.',
    ],
  },
  {
    version: '1.0.1',
    date: '2026-12-29',
    points: [
      'The website and the app have an address of their own.',
      'The first line of the website is now: The marketplace for card shows.',
    ],
  },
  {
    version: '1.0.0',
    date: '2026-12-28',
    points: [
      'The first version online, for testing: the website and the app.',
      'Scan slabs, add cards, open a table at a show, make offers, chat, and sell at the booth.',
    ],
  },
];
