import { z } from 'zod';

/**
 * Fees, limits, expiry windows and plan prices (AGENTS.md ground rule 6).
 *
 * Change a number here, never in feature code. Business rules in packages/domain take these values
 * as arguments, so a test can pass its own. Rates are whole basis points (1 bp = 0.01%) and money is
 * whole cents, so no floating point number is ever stored.
 */
const cents = z.int().nonnegative();
const basisPoints = z.int().min(0).max(10_000);
const minutes = z.int().positive();
/** So many at once, and then as many again in this time, spread evenly. All limits of a list hold. */
const limit = z.strictObject({ max: z.int().positive(), seconds: z.int().positive() });
const limits = z.array(limit).min(1);
/** How much of one kind of work runs at the same time, and how much of it for one caller. */
const gate = z
  .strictObject({
    places: z.int().positive(),
    placesEach: z.int().positive(),
    waitingEach: z.int().nonnegative(),
    /** How long somebody waits for their turn before they are refused. */
    seconds: z.int().positive(),
  })
  .refine((size) => size.placesEach <= size.places, { message: 'More places than there are' });

export type Limit = z.infer<typeof limit>;
export type GateSize = z.infer<typeof gate>;

const planSchema = z.strictObject({
  /** null = price agreed per customer. */
  monthlyPriceCents: cents.nullable(),
  /** null = unlimited. Counts what is published and not sold yet. */
  publishedItemLimit: z.int().positive().nullable(),
  /** The app's own fee on an online sale. 0 = the seller pays processing only. */
  appFeeBps: basisPoints,
  /** Whether the owner can invite staff to sell under the seller account. */
  staffLogins: z.boolean(),
  /** Whether the owner sees profit and loss. What they typed in is theirs in every plan. */
  profitReport: z.boolean(),
  /** Also for each show. */
  profitByShow: z.boolean(),
});

/** Next to the limit of the person, for the routes that name one of them. */
const limitedRoutes = z.strictObject({
  searches: limits,
  scans: limits,
  imports: limits,
  photos: limits,
  offers: limits,
  bids: limits,
  bidAnswers: limits,
  messages: limits,
  conversations: limits,
  reports: limits,
  /** To choose a handle tells who has one already. */
  handles: limits,
  /** Each asks Stripe. */
  payments: limits,
  savedCards: limits,
  newCards: limits,
  /** Each new phone gets a message. */
  devices: limits,
  /** Each asks a grader, and everybody shares certLookupsPerDay. */
  graderChecks: limits,
  adminActions: limits,
});

export type LimitedRoute = keyof z.infer<typeof limitedRoutes>;

export const businessConfigSchema = z.strictObject({
  /**
   * How often somebody may ask. The process counts it in its memory, so with two of them it can be twice as much.
   * What has to hold exactly, such as the open offers of a buyer, is a rule of its own and counted in the database.
   */
  limits: z.strictObject({
    /** Everything that one signed-in person asks. */
    person: limits,
    /** Everything without a sign-in from one address. A whole hall can be behind one. */
    address: limits,
    routes: limitedRoutes,
    /** To join the waitlist: from one address, where a whole hall can be, and for everybody together. */
    waitlist: z.strictObject({ address: limits, everybody: limits }),
    /** A search takes long, so a few people with many searches would keep everyone else waiting. */
    searchesAtOnce: gate,
    importsAtOnce: gate,
  }),
  currency: z.literal('USD'),
  /** Everyone confirms at sign-up that they are at least this old. */
  minimumAge: z.int().positive(),
  /** How a seller earns level 3 without an admin. null = only an admin grants it. */
  trustedLevel: z.strictObject({ completedSales: z.int().positive().nullable() }),
  /** Estimated card processing cost: rate on the whole charge, plus a fixed amount. */
  processing: z.strictObject({ rateBps: basisPoints, fixedCents: cents }),
  plans: z.strictObject({
    free: planSchema,
    seller: planSchema,
    team: planSchema,
    corporate: planSchema,
  }),
  windows: z
    .strictObject({
      boothOfferMinutes: minutes,
      boothHoldMinutes: minutes,
      onlineOfferMinutes: minutes,
      bidMinutes: minutes,
      /** To answer an offer for a card that is only shown in a collection. */
      collectionOfferMinutes: minutes,
      /** Until the two have agreed how they pay, and have handed that card over. */
      collectionHoldMinutes: minutes,
      /** Time after delivery to report a problem. The payout waits for it. */
      inspectionMinutes: minutes,
      staffInviteMinutes: minutes,
      /** To pay online: from the accepted offer, and again when a payment has failed (Q8). */
      fixPaymentMinutes: minutes,
      /** To send what was paid. Then the buyer gets the money back. */
      shipMinutes: minutes,
      /** From when it was sent. Without a word from the buyer it then counts as delivered. */
      deliveryMinutes: minutes,
      /** From when it was sent. Only then a buyer can say that it never came. */
      notReceivedAfterMinutes: minutes,
      /** For a seller to answer a dispute. Then an admin decides. */
      disputeAnswerMinutes: minutes,
      /** For a buyer to send a card back. */
      returnMinutes: minutes,
      /** How often a dispute that waits for an admin raises an alarm. */
      adminReminderMinutes: minutes,
      /** To rate the other side. */
      ratingMinutes: minutes,
      /**
       * How long the page where a plan is bought stays open. The provider allows 30 minutes to a day, counted
       * from when it hears of it, so a little more than 30 has to be left when it does.
       */
      planCheckoutMinutes: z
        .int()
        .min(35)
        .max(24 * 60),
      /** How long a seller keeps a plan that they could not pay for. */
      planPastDueMinutes: minutes,
    })
    .refine((times) => times.notReceivedAfterMinutes < times.deliveryMinutes, {
      message: 'A buyer could never say that a parcel did not come',
    }),
  /** How many open offers one buyer can have, on all items together. */
  openOffersPerBuyer: z.int().positive(),
  feed: z.strictObject({
    /** Of a purchase from an offer, until the buyer says something else. A bid says it itself. */
    buyersAnonymousAtFirst: z.boolean(),
    /** The bar on All cards with what sold lately. */
    bar: z.strictObject({
      /** false takes it away for everybody. */
      isOn: z.boolean(),
      /** With fewer sales it would look as if nobody buys here. */
      fromSales: z.int().positive(),
      /** Made in so many days: today and the days before, in UTC. */
      days: z.int().positive(),
    }),
  }),
  comps: z
    .strictObject({
      /** How far back sales count: today and the days before, in UTC. */
      days: z.int().positive(),
      /** The typical price is made of the newest sale of so many sellers at most. */
      newestSellers: z.int().positive(),
      /** With fewer sellers there is none, because one of them could make it up. */
      typicalFromSellers: z.int().positive(),
      /** Other sites that we link to. We take nothing from them (Q14). */
      sites: z.array(z.enum(['ebay', 'fanatics_collect'])),
      /** The history of sales has so many at most, the newest. Its numbers are always about all of them. */
      historyPoints: z.int().positive(),
    })
    .refine((comps) => comps.typicalFromSellers <= comps.newestSellers, {
      message: 'There would never be a typical price',
    }),
  wants: z.strictObject({ perPerson: z.int().positive() }),
  follows: z.strictObject({ perPerson: z.int().positive() }),
  /** "What people want" (D76). Never who, and never what they would pay. */
  wanted: z.strictObject({
    /**
     * The day on which the app has told people that we count, in UTC. Only what they add after that day counts, because
     * until then they read that nobody sees their list. null = the app has not said it yet, and nothing is counted.
     */
    since: z.iso.date().nullable(),
    /**
     * What shows is the highest of these that the number of people reaches, so that nobody sees one of them come or go.
     * Below the first one nothing shows: at a booth, the only person who looks for a card is the one who stands there.
     */
    steps: z
      .array(z.int().min(10))
      .min(1)
      .refine((steps) => steps.every((step, at) => at === 0 || step > (steps[at - 1] ?? 0)), {
        message: 'Each step has to be higher than the one before',
      }),
    /** At most so many, and with fewer than `fromCards` it is no list. */
    cards: z.int().positive(),
    fromCards: z.int().positive(),
    /** Sales, and the change of the price, are about so many days: today and the days before, in UTC. The API says 30. */
    days: z.literal(30),
    /** With fewer sales in these days their number does not show. */
    fromSales: z.int().positive(),
    /** So many different sellers in these days and in as many before, or the price has no change. */
    changeFromSellers: z.int().positive(),
  }),
  /** How many people watch an item (D76). Never who. */
  watchers: z.strictObject({
    /** As `wanted.since`, for a heart. null = no item says how many watch it. */
    since: z.iso.date().nullable(),
    /**
     * With fewer nothing shows. Not below 3: whoever is one of 2 would know that the number is about one other person.
     */
    from: z.int().min(3),
  }),
  /** The first page of the app, what waits for somebody. The numbers next to it are always about all of them. */
  home: z.strictObject({
    offers: z.int().positive(),
    sales: z.int().positive(),
    threads: z.int().positive(),
    /** Of what waits for somebody else. */
    theirs: z.int().positive(),
  }),
  notifications: z.strictObject({
    /** Phones that get news while the app is closed. With one more, the one that was silent for longest goes. */
    devicesPerPerson: z.int().positive(),
    /** Also for a phone where nobody has opened the app since. */
    keepDays: z.int().positive(),
    /** Older news never goes to a phone. So a new service does not begin with a year of old news. */
    sendWithinMinutes: minutes,
    /** Before the same unread news goes to a phone again. */
    againAfterMinutes: minutes,
    alertsAgainAfterMinutes: minutes,
  }),
  moderation: z.strictObject({
    openReportsPerPerson: z.int().positive(),
    noteLength: z.int().positive(),
    answerLength: z.int().positive(),
    /** How long the second factor of an admin counts after they typed it. */
    secondFactorHours: z.int().positive(),
    /** More in an hour raises an alarm: perhaps somebody else has the account. */
    adminActionsPerHour: z.int().positive(),
    suspensionsPerHour: z.int().positive(),
  }),
  /** What the owner wants to be different in the app. */
  changes: z.strictObject({ textLength: z.int().positive() }),
  bids: z.strictObject({
    /** How many open bids one person can have, and how much they promise with all of them together. */
    openPerBuyer: z.int().positive(),
    openCentsPerBuyer: z.int().positive(),
    /** Whether someone may bid on what their own seller account has published. */
    onOwnListings: z.boolean(),
    /** So many purchases that came to nothing before they were paid, in so many days, stop new bids. */
    unpaidLimit: z.int().positive(),
    unpaidDays: z.int().positive(),
    /** Of one grade, on the page of a card. */
    shownPerGrade: z.int().positive(),
    /**
     * Everyone sees the bids as they were at the last full step. With live bids someone who watches the page
     * could tell which ones belong to one person, and so who is behind the anonymous ones.
     */
    shownEveryMinutes: minutes,
    /** Whether one person may have open bids with and without their name at the same time. */
    mixedNames: z.boolean(),
    /** So many sales from bids that a seller has ended, in so many days, stop them from accepting bids. */
    givenUpLimit: z.int().positive(),
    givenUpDays: z.int().positive(),
    /**
     * So many of these do not count, because the bidder came to the table and paid there. Those above it count
     * like the others: only the seller says that the bidder came, and could otherwise read one name after the
     * other with the same slab.
     */
    atTableLimit: z.int().nonnegative(),
  }),
  /** How old a booth sale can be when a phone sends it. More is probably a wrong year. */
  boothSaleMostDaysAgo: z.int().positive(),
  payments: z.strictObject({
    /** For one sale, with shipping. The limits of the provider. */
    smallestChargeCents: z.int().positive(),
    largestChargeCents: z.int().positive(),
  }),
  shipping: z.strictObject({
    /** From this price of the item a parcel needs a signature (PAY-3). null = never, not decided yet (Q11). */
    signatureFromCents: z.int().positive().nullable(),
  }),
  disputes: z.strictObject({
    photosPerSide: z.int().positive(),
    /** In characters. */
    noteLength: z.int().positive(),
  }),
  ratings: z.strictObject({
    /** In characters. */
    commentLength: z.int().positive(),
  }),
  messages: z.strictObject({
    /** In characters. */
    maxLength: z.int().positive(),
    reportNoteLength: z.int().positive(),
  }),
  /**
   * The graders whose answers we may save. One is added only after it has allowed that in writing (Q3). PSA is not
   * even possible here, because the table refuses its answers. It is added here only together with the migration
   * that takes cert_lookups_no_psa away: Postgres writes each row that it refuses into its own log.
   */
  graderAnswersKept: z.array(z.enum(['BGS', 'SGC', 'CGC', 'TAG'])),
  /**
   * Our own limit for each grader, for the job and for whoever checks a number in the app. The one of PSA is per account,
   * so take it from their portal.
   */
  certLookupsPerDay: z.int().nonnegative(),
  photos: z.strictObject({
    /** What the app sends after it has made the picture smaller (docs/SLAB_CAPTURE.md). */
    uploadBytes: z.int().positive(),
    /** For one item, with its front and back. */
    perItem: z.int().positive(),
    /** Of one seller, not uploaded yet or not processed yet. Uploads stay unlimited (LIST-1), only not all at once. */
    openPerSeller: z.int().positive(),
    viewLinkMinutes: minutes,
    /** How long a seller can see why a photo was rejected. */
    showRejectedMinutes: minutes,
  }),
  inventory: z.strictObject({
    /** How many items one request can publish or take down. */
    bulkItems: z.int().positive(),
    importRows: z.int().positive(),
    importBytes: z.int().positive(),
    /** Each row takes a step for each column. */
    importColumns: z.int().positive(),
  }),
  collections: z.strictObject({
    /** So many cards somebody can have in theirs. */
    cards: z.int().positive(),
  }),
  shows: z.strictObject({
    /** More is probably a mistake: a show that comes every month is a show of its own each time. */
    maxDays: z.int().positive(),
    /** Of the own list, by booth. Nobody walks to more tables than this. */
    cardsToWalkTo: z.int().positive(),
  }),
  /** The page of the waitlist says how long. More would break that promise for those who are on it already. */
  waitlist: z.strictObject({ keepDays: z.int().positive() }),
  search: z.strictObject({
    /** More than this are not counted: "1,000+". */
    countUpTo: z.int().positive(),
    /** How many listings a search tries in their order, before it collects everything that fits. */
    walk: z.int().positive(),
    /** How old the words may be that typing mistakes are corrected with. */
    knownWordsMinutes: minutes,
  }),
  /** The list of public pages for search engines. */
  website: z
    .strictObject({
      sitemapMinutes: minutes,
      sitemapCards: z.int().positive(),
      sitemapBoxes: z.int().positive(),
      sitemapCollections: z.int().positive(),
    })
    .refine((list) => list.sitemapCards + list.sitemapBoxes + list.sitemapCollections <= 49_000, {
      message: 'A sitemap has room for 50,000 addresses, and shows and other pages are in it too',
    }),
});

export type BusinessConfig = z.infer<typeof businessConfigSchema>;
export type PlanId = keyof BusinessConfig['plans'];

/** In minutes. */
const HOUR = 60;
/** In seconds. */
const EACH_MINUTE = 60;
const EACH_HOUR = 60 * EACH_MINUTE;
const EACH_DAY = 24 * EACH_HOUR;

export const businessConfig: BusinessConfig = businessConfigSchema.parse({
  limits: {
    person: [{ max: 600, seconds: EACH_MINUTE }],
    address: [{ max: 6_000, seconds: EACH_MINUTE }],
    routes: {
      searches: [{ max: 120, seconds: EACH_MINUTE }],
      scans: [{ max: 60, seconds: EACH_MINUTE }],
      imports: [{ max: 10, seconds: 10 * EACH_MINUTE }],
      photos: [{ max: 120, seconds: EACH_MINUTE }],
      offers: [{ max: 60, seconds: EACH_HOUR }],
      bids: [{ max: 60, seconds: EACH_HOUR }],
      bidAnswers: [{ max: 30, seconds: EACH_HOUR }],
      messages: [
        { max: 30, seconds: EACH_MINUTE },
        { max: 1_000, seconds: EACH_DAY },
      ],
      conversations: [
        { max: 20, seconds: EACH_HOUR },
        { max: 60, seconds: EACH_DAY },
      ],
      reports: [{ max: 20, seconds: EACH_DAY }],
      handles: [{ max: 10, seconds: 10 * EACH_MINUTE }],
      payments: [
        { max: 6, seconds: EACH_MINUTE },
        { max: 60, seconds: EACH_HOUR },
      ],
      savedCards: [{ max: 30, seconds: EACH_MINUTE }],
      newCards: [{ max: 10, seconds: EACH_HOUR }],
      devices: [{ max: 20, seconds: EACH_HOUR }],
      graderChecks: [{ max: 5, seconds: EACH_DAY }],
      adminActions: [{ max: 120, seconds: EACH_HOUR }],
    },
    waitlist: {
      address: [{ max: 1_000, seconds: EACH_DAY }],
      everybody: [
        { max: 2_000, seconds: EACH_HOUR },
        { max: 10_000, seconds: EACH_DAY },
      ],
    },
    searchesAtOnce: { places: 4, placesEach: 2, waitingEach: 20, seconds: 3 },
    importsAtOnce: { places: 1, placesEach: 1, waitingEach: 2, seconds: 20 },
  },
  currency: 'USD',
  minimumAge: 18, // decision D8
  trustedLevel: { completedSales: null }, // not decided yet, see D9
  processing: { rateBps: 290, fixedCents: 30 }, // PRD section 6: 2.9% + 30 cents
  plans: {
    // PRD section 6. The ids are internal names: the PRD only names plans by price.
    free: {
      monthlyPriceCents: 0,
      publishedItemLimit: 50,
      appFeeBps: 400,
      staffLogins: false,
      profitReport: false,
      profitByShow: false,
    },
    seller: {
      monthlyPriceCents: 3_000,
      publishedItemLimit: null,
      appFeeBps: 0,
      staffLogins: false,
      profitReport: true,
      profitByShow: false,
    },
    team: {
      monthlyPriceCents: 10_000,
      publishedItemLimit: null,
      appFeeBps: 0,
      staffLogins: true,
      profitReport: true,
      profitByShow: true,
    },
    corporate: {
      monthlyPriceCents: null,
      publishedItemLimit: null,
      appFeeBps: 0,
      staffLogins: true,
      profitReport: true,
      profitByShow: true,
    },
  },
  windows: {
    boothOfferMinutes: 30, // DEAL-6
    boothHoldMinutes: 30, // DEAL-6
    onlineOfferMinutes: 48 * HOUR, // DEAL-7
    bidMinutes: 48 * HOUR, // DEAL-7
    collectionOfferMinutes: 48 * HOUR, // Q116
    collectionHoldMinutes: 7 * 24 * HOUR, // Q116
    inspectionMinutes: 48 * HOUR, // PAY-2, TRUST-3
    staffInviteMinutes: 7 * 24 * HOUR,
    fixPaymentMinutes: 24 * HOUR,
    shipMinutes: 5 * 24 * HOUR,
    deliveryMinutes: 14 * 24 * HOUR,
    notReceivedAfterMinutes: 7 * 24 * HOUR,
    disputeAnswerMinutes: 72 * HOUR,
    returnMinutes: 7 * 24 * HOUR,
    adminReminderMinutes: 24 * HOUR,
    ratingMinutes: 14 * 24 * HOUR,
    planCheckoutMinutes: HOUR,
    planPastDueMinutes: 14 * 24 * HOUR,
  },
  openOffersPerBuyer: 25,
  feed: {
    buyersAnonymousAtFirst: true,
    bar: { isOn: true, fromSales: 10, days: 30 },
  },
  comps: {
    days: 365,
    newestSellers: 20,
    typicalFromSellers: 5,
    sites: ['ebay', 'fanatics_collect'],
    historyPoints: 500,
  },
  wants: { perPerson: 500 },
  follows: { perPerson: 500 },
  wanted: {
    since: '2026-12-30', // the day on which the app has said it, see D76
    steps: [10, 15, 20, 30, 50, 75, 100, 150, 200, 300, 500, 1_000, 2_000, 5_000],
    cards: 24,
    fromCards: 5,
    days: 30,
    fromSales: 10,
    changeFromSellers: 5,
  },
  watchers: {
    since: '2026-12-30', // the same
    from: 3,
  },
  home: { offers: 20, sales: 20, threads: 20, theirs: 5 },
  notifications: {
    devicesPerPerson: 10,
    keepDays: 90,
    sendWithinMinutes: 60,
    againAfterMinutes: 15,
    alertsAgainAfterMinutes: 24 * HOUR,
  },
  moderation: {
    openReportsPerPerson: 20,
    noteLength: 1_000,
    answerLength: 1_000,
    secondFactorHours: 12, // one day at a show
    adminActionsPerHour: 60,
    suspensionsPerHour: 5,
  },
  changes: { textLength: 2_000 },
  bids: {
    openPerBuyer: 25,
    openCentsPerBuyer: 1_000_000,
    onOwnListings: false,
    unpaidLimit: 2,
    unpaidDays: 30,
    shownPerGrade: 5,
    shownEveryMinutes: 60,
    mixedNames: false,
    givenUpLimit: 2,
    givenUpDays: 30,
    atTableLimit: 5,
  },
  boothSaleMostDaysAgo: 400,
  messages: { maxLength: 2_000, reportNoteLength: 1_000 },
  payments: { smallestChargeCents: 50, largestChargeCents: 99_999_999 },
  shipping: { signatureFromCents: null },
  disputes: { photosPerSide: 10, noteLength: 1_000 },
  ratings: { commentLength: 500 },
  graderAnswersKept: [],
  certLookupsPerDay: 25,
  photos: {
    uploadBytes: 1_800_000,
    perItem: 10,
    openPerSeller: 200, // front and back of 100 slabs (LIST-4)
    viewLinkMinutes: HOUR,
    showRejectedMinutes: 7 * 24 * HOUR,
  },
  // Uploads are unlimited (LIST-1). These only keep one request short; a seller can send many.
  inventory: {
    bulkItems: 500,
    importRows: 5_000,
    importBytes: 2 * 1024 * 1024,
    importColumns: 300,
  },
  collections: { cards: 1_000 },
  shows: { maxDays: 14, cardsToWalkTo: 200 },
  waitlist: { keepDays: 365 },
  search: { countUpTo: 1_000, walk: 2_000, knownWordsMinutes: 10 },
  website: {
    sitemapMinutes: 10,
    sitemapCards: 41_000,
    sitemapBoxes: 4_000,
    sitemapCollections: 4_000,
  },
});
