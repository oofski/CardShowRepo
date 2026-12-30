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
    version: '1.0.31',
    date: '2026-12-29',
    points: [
      'The app and the website have a new look: open and white, with your blue in place of black, round buttons and no boxes.',
      'The pictures on the website show the new app.',
    ],
  },
  {
    version: '1.0.30',
    date: '2026-12-29',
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
  {
    version: '1.0.26',
    date: '2026-12-29',
    points: [
      'The dashboard shows who joined the waitlist and who has an account, with email, phone number and date. You can search both lists.',
    ],
  },
  {
    version: '1.0.25',
    date: '2026-12-29',
    points: [
      'On a computer you can search all cards from almost every page.',
      'The page of a card has a larger photo and uses the whole width on a computer, with "Make offer" right below the price.',
      '"Add price alert" and "Message seller" are buttons on the page of a card.',
      '"Ask me" is as large as a price, the order of the cards stands in a box, and a switch that is on is black.',
      'The filter for slabs is called "Graded only", and the number of a slab is called "Certificate number".',
    ],
  },
  {
    version: '1.0.24',
    date: '2026-12-29',
    points: [
      'Your inventory shows how many cards you have not sold yet in a large number, with "Add item" next to it.',
      'Each card in the inventory has the button "Sold at booth", and you publish the cards that you select.',
      'Under Sell, the two scans are large areas that are easy to hit.',
      'Team says what the owner and the staff may do.',
    ],
  },
  {
    version: '1.0.23',
    date: '2026-12-29',
    points: [
      'Joining the waitlist is quicker: your email, and a phone number if you like.',
      'The form is in the middle of the page, with "18+ only" below the button.',
    ],
  },
  {
    version: '1.0.22',
    date: '2026-12-29',
    points: [
      'The website has less small print.',
      'A small repair: whoever works in a shop always reads whose collection a card leaves.',
    ],
  },
  {
    version: '1.0.21',
    date: '2026-12-29',
    points: ['The app asks our server for less while you search, so it uses less of your data.'],
  },
  {
    version: '1.0.20',
    date: '2026-12-29',
    points: [
      'Sold prices have a chart now, with a dot for each sale. It appears once a card has its first sale here.',
    ],
  },
  {
    version: '1.0.19',
    date: '2026-12-29',
    points: [
      'Add a slab that you looked up to your shop with one tap.',
      'After you look up a slab, see what the same card sold for.',
      'A small repair: the app works without a connection right after your first visit.',
    ],
  },
  {
    version: '1.0.18',
    date: '2026-12-29',
    points: [
      'We are getting ready to show what a card sold for over time. There is nothing new to see yet.',
    ],
  },
  {
    version: '1.0.17',
    date: '2026-12-29',
    points: [
      'On a computer the filters stand beside the cards.',
      'The app starts a little faster.',
    ],
  },
  {
    version: '1.0.16',
    date: '2026-12-29',
    points: ['Make a picture of your card on white, for other stores.'],
  },
  {
    version: '1.0.15',
    date: '2026-12-29',
    points: [
      'The page of a card shows who else has the same one, the cheapest first.',
      'On a computer the photo of a card stands on the left, and all about it on the right.',
    ],
  },
  {
    version: '1.0.14',
    date: '2026-12-29',
    points: [
      'You can make an offer for a card that somebody shows in their collection. Only the owner sees it, and has two days to answer.',
      'After a yes the card is held for 7 days. You arrange yourselves how to pay and hand it over: the money does not go through the app, and we do not hold it for you.',
      'Offers are on for every collection that is shown, also if you showed yours before. You can switch them off for all cards or for one.',
    ],
  },
  {
    version: '1.0.13',
    date: '2026-12-29',
    points: [
      'The pictures of cards are clearer: even light, and the card itself without its sleeve, its toploader or the table.',
      'A lamp covers a part of the card? The app says so, and a second photo of the same side takes the light away.',
      'While you photograph a card, the light of the phone stays off.',
    ],
  },
  {
    version: '1.0.12',
    date: '2026-12-29',
    points: [
      'Look up any slab with the camera: its number, and the record of its grader. You need no account for it.',
    ],
  },
  {
    version: '1.0.11',
    date: '2026-12-29',
    points: ['On your own card you see what the same card sold for.'],
  },
  {
    version: '1.0.10',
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
    version: '1.0.9',
    date: '2026-12-29',
    points: [
      'A small chip says whether you are a buyer or a seller now: blue for buying, green for selling.',
      'Tap it and choose the other side. It is one account, and the menu changes with it.',
      'Sellers have their inventory and their tables in the menu, and buyers have cards, booths and what they watch.',
      'Whoever is new says at the start what they want to do first.',
    ],
  },
  {
    version: '1.0.8',
    date: '2026-12-29',
    points: ['An alert for a card begins with the grade that you are looking at.'],
  },
  {
    version: '1.0.7',
    date: '2026-12-29',
    points: ['Prices and the titles of pages are larger, as in the design.'],
  },
  {
    version: '1.0.6',
    date: '2026-12-29',
    points: [
      'The first line of the website is now: The convenient marketplace for card shows.',
      'The sign in the tab is black, with nothing behind it. On the home screen it is black on white.',
    ],
  },
  {
    version: '1.0.5',
    date: '2026-12-29',
    points: [
      'The new logo stands on the website and in the app, and its sign in the tab of the browser and on the home screen.',
    ],
  },
  {
    version: '1.0.4',
    date: '2026-12-29',
    points: [
      'The website says first what matters most: your booth stays open before, during and after the show.',
      'Two new parts show what happens before, during and after a show, and how buyers ask for a card.',
    ],
  },
  {
    version: '1.0.3',
    date: '2026-12-29',
    points: [
      'We have better tools of our own to look after the marketplace.',
      'The first line of the website stays beside its picture on every window.',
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
