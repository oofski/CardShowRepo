/** What a person notices of a version. */
export interface Release {
  /** As in package.json. The middle number goes up with something new, the last one with a correction. */
  version: string;
  /** The day on which it went online. */
  date: string;
  points: readonly string[];
}

/** The newest one first. CHANGELOG.md has the same words, and a test compares the two. */
export const RELEASES: readonly [Release, ...Release[]] = [
  {
    version: '1.2.0',
    date: '2026-12-29',
    points: [
      'For the owner: a dashboard with new people, shops, cards, offers and sales of the last 7, 30 or 90 days.',
      'It also shows whether everything is running, and what waits for a person.',
      'The owner can write down what should be different, on phones, on computers or on both, and sees how far it is.',
      'On a computer the dashboard has its own place in the menu.',
    ],
  },
  {
    version: '1.1.0',
    date: '2026-12-29',
    points: [
      'Sell any card, graded or not: take a picture, and it becomes a clean studio picture.',
      'You see the finished picture before you save it, and can move its corners.',
      'A graded card needs its grade, but its number can be left out.',
      'On a computer the menu is on the left, and the page beside it.',
      'This page: what is new in each version.',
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
