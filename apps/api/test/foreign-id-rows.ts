import { randomUUID } from 'node:crypto';

import {
  disputeEvidence,
  items,
  messages,
  notices,
  ratings,
  reports,
  reservations,
  sealedProducts,
  threads,
  users,
} from '@app/db';
import { uploadKey } from '@app/domain';
import { eq } from 'drizzle-orm';

import { bidTools, SLAB } from './bids-scene.ts';
import { giveCard } from './purchase-scene.ts';
import { DAY, type Person, type TestApi } from './test-api.ts';

/** A request with an id, in the words of findIdFields(). */
export interface Row {
  /** Things of other people, or that nobody may see. Each has to look like one that does not exist. */
  foreign: string[];
  /** With this one the request works, so it is right in every other way. Missing where the answer is always the same. */
  own?: string;
  who: Person;
  path?: Record<string, string>;
  query?: string;
  /** What else is in the body. A function gives all of it. */
  body?: Record<string, unknown> | ((id: string) => Record<string, unknown> | string);
  /** How many queries more it may take when there is such a thing. One, unless only an admin could measure it. */
  moreQueries?: number;
}

// Where everybody who gets so far may use every id.
const EVERY_SHOW = 'every show is public';
const EVERY_CASE = 'an admin may see every case';
export const PUBLIC: Record<string, string> = {
  'GET /v1/listings query showId': EVERY_SHOW,
  'GET /v1/shows/{showId} path showId': EVERY_SHOW,
  'GET /v1/shows/{showId}/booths path showId': EVERY_SHOW,
  'POST /v1/shows/{showId}/booths path showId': EVERY_SHOW,
  'GET /v1/shows/{showId}/mine path showId': EVERY_SHOW,
  'POST /v1/items/{itemId}/mark-sold body showId': EVERY_SHOW,
  'GET /v1/sales query showId': EVERY_SHOW,
  'GET /v1/seller/pnl query showId': EVERY_SHOW,
  'GET /v1/seller/pnl/items query showId': EVERY_SHOW,
  'GET /v1/seller/expenses query showId': EVERY_SHOW,
  'POST /v1/seller/expenses body showId': EVERY_SHOW,
  'GET /v1/wants/matches query showId': EVERY_SHOW,
  'POST /v1/follows body showId': EVERY_SHOW,
  'GET /v1/admin/reports query after': EVERY_CASE,
  'GET /v1/admin/notices query after': EVERY_CASE,
  'GET /v1/admin/disputes query after': EVERY_CASE,
};

/** Two sellers who know nothing of each other, their buyers, and all that the requests need. */
export async function createRows(api: TestApi): Promise<Record<string, Row>> {
  const { db } = api;
  const { addShop, addCopy, addBidder } = bidTools(api);
  const [mine, theirs] = [await addShop({ plan: 'team' }), await addShop({ plan: 'team' })];
  const me = mine.owner;
  const { person: theirBuyer, card: theirPayment } = await addBidder();
  const [myPayment, myOtherPayment] = [await giveCard(api, me), await giveCard(api, me)];
  const admin = await api.addPerson({ hasSecondFactor: true }, { isAdmin: true });
  const say = async (who: Person, path: string, body: object) => {
    const answer = await api.call(who, 'POST', `/v1${path}`, { ...body });
    if (answer.statusCode >= 300) throw new Error(`${path}: ${answer.body}`);
    return answer.json<{ id: string }>().id;
  };

  const addBox = async (upc: string, sellerId?: string) => {
    const id = randomUUID();
    const box = { sport: 'baseball', brand: 'Topps', year: '2024', boxType: 'blaster' } as const;
    const values = { id, upc, sellerId, ...box, name: 'Chrome', searchWords: [], source: 'list' };
    await db.insert(sealedProducts).values(values);
    return id;
  };
  const isHidden = { sellerId: theirs.sellerId, source: 'seller' };
  const [card, otherCard, hiddenCard] = [
    await api.addCard(),
    await api.addCard(),
    await api.addCard(isHidden),
  ];
  const [box, hiddenBox] = [
    await addBox('00887521124350'),
    await addBox('00887521124367', theirs.sellerId),
  ];
  const [live, isPrivate] = [
    { visibility: 'live' } as const,
    { cardId: hiddenCard, visibility: 'private' } as const,
  ];
  const theirItem = await api.addItem(theirs.sellerId, { ...live, cardId: card });
  const theirHidden = await api.addItem(theirs.sellerId, isPrivate);
  await api.addItem(theirs.sellerId, { ...live, cardId: null, sealedProductId: box });
  await api.addItem(theirs.sellerId, { cardId: null, sealedProductId: hiddenBox });
  const myItem = await api.addItem(mine.sellerId, { ...live, cardId: otherCard });

  // Shows and booths.
  const date = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
  const days = { startsAt: new Date(`${date}T14:00:00Z`), endsAt: new Date(`${date}T22:00:00Z`) };
  const myShow = await api.addShow({ ...days, organizerUserId: me.id });
  const show = await api.addShow(days);
  const booth = await api.addBooth(show, theirs.sellerId, { tableNumber: '1' });
  const invited = await api.addBooth(myShow, theirs.sellerId, { status: 'invited' });
  const notShown = await api.addBooth(show, (await addShop()).sellerId, { status: 'invited' });

  // Conversations. The other side has written to the seller, and to me.
  const addThread = async (itemId: string, sellerId: string, buyerId: string) => {
    const [threadId, messageId] = [randomUUID(), randomUUID()];
    const thread = { id: threadId, itemId, sellerId, buyerId, about: 'A card' };
    await db.insert(threads).values({ ...thread, messageCount: 1, lastMessageAt: new Date() });
    const message = { id: messageId, threadId, senderId: buyerId, number: 1, body: 'Hello' };
    await db.insert(messages).values(message);
    return { threadId, messageId };
  };
  const theirThread = await addThread(theirItem, theirs.sellerId, theirBuyer.id);
  const visitor = await api.addPerson();
  const myThread = await addThread(myItem, mine.sellerId, visitor.id);

  // Offers online, with an answer of the seller that waits for me.
  const online = { channel: 'online', amountCents: 1_000 };
  const addOnline = () => api.addItem(theirs.sellerId, { ...live, ships: true });
  const addCounter = async () => {
    const terms = { ...online, paymentMethodId: myPayment };
    const offerId = await say(me, `/items/${await addOnline()}/offers`, terms);
    return say(theirs.owner, `/offers/${offerId}/counter`, { amountCents: 2_000 });
  };
  const theirOffer = await api.addOffer(theirItem, { buyerId: theirBuyer.id });
  const addHold = async (sellerId: string) => {
    const itemId = await api.addItem(sellerId, live);
    const [hold] = await db
      .select()
      .from(reservations)
      .where(eq(reservations.id, await api.holdItem(itemId)));
    return { itemId, offerId: hold?.offerId ?? '' };
  };
  const [myHold, theirHold] = [await addHold(mine.sellerId), await addHold(theirs.sellerId)];

  // Bids for a card that I do not sell, and for one that I do.
  const bid = { isAnonymous: true, amountCents: 1_000, paymentMethodId: myPayment };
  const [wanted, sold, asked] = [await api.addCard(), await api.addCard(), await api.addCard()];
  const myBid = await say(me, '/bids', { ...bid, cardId: wanted, slab: SLAB });
  const theirBid = await api.addBid({ cardId: wanted, buyerId: theirBuyer.id });
  const bidForMe = await api.addBid({ cardId: sold, buyerId: theirBuyer.id });
  await api.addBid({ cardId: asked, buyerId: theirBuyer.id });
  const myCopy = await addCopy(mine.sellerId, sold);
  const theirCopy = await addCopy(theirs.sellerId, sold);
  const theirPrivateCopy = await addCopy(theirs.sellerId, sold, { visibility: 'private' });

  // Sales that everyone can see, and others.
  const buyerId = theirBuyer.id;
  const sell = async (state: 'sold' | 'completed' | 'delivered', of = card, to = buyerId) => {
    const itemId = await api.addItem(theirs.sellerId, { cardId: of });
    const paymentState = state === 'completed' ? 'paid_out' : 'paid';
    return (await api.addOnlineSale(itemId, { state, paymentState, buyerId: to })).saleId;
  };
  const publicSales = [await sell('completed'), await sell('completed'), await sell('completed')];
  const [lastSale = ''] = publicSales.toReversed();
  const [hiddenSale, elsewhere] = [await sell('sold'), await sell('completed', wanted)];
  const [myPurchase, theirPurchase] = [
    await sell('delivered', card, me.id),
    await sell('delivered'),
  ];
  const addEvidence = async (saleId: string, userId: string) => {
    const id = randomUUID();
    await db.insert(disputeEvidence).values({ id, saleId, userId, side: 'buyer' });
    const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
    api.storage.files.set(uploadKey(id), file);
    return id;
  };
  const rate = async (saleId: string, rateeId: string, visibleAt: Date) => {
    const id = randomUUID();
    const sides = { side: 'buyer', raterId: buyerId, rateeId } as const;
    await db.insert(ratings).values({ id, saleId, stars: 5, visibleAt, ...sides });
    return id;
  };
  const daysAgo = (count: number) => new Date(Date.now() - count * DAY);
  const [oldest = '', middle = ''] = publicSales;
  await rate(oldest, theirs.owner.id, daysAgo(5));
  const rating = await rate(middle, theirs.owner.id, daysAgo(4));
  const lateRating = await rate(lastSale, theirs.owner.id, daysAgo(-4));
  const ratingOfOthers = await rate(elsewhere, visitor.id, daysAgo(1));

  const slab = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;
  /** A photo of a slab of mine, and one of theirs. */
  const addPhotos = async (values: Parameters<TestApi['addPhoto']>[1]) => {
    const itemId = await api.addItem(mine.sellerId, slab);
    return {
      foreign: [await api.addPhoto(await api.addItem(theirs.sellerId, slab), values)],
      own: await api.addPhoto(itemId, values),
      path: { itemId },
    };
  };
  const found = { cornerState: 'found', foundCorners: null, measured: null } as const;

  // For admins. Not even they learn what was always private.
  const addReport = async (person: Person) => {
    const id = randomUUID();
    const about = { subject: 'person', subjectId: person.id, reportedUserId: person.id } as const;
    await db.insert(reports).values({ id, reporterId: me.id, ...about, reason: 'scam' });
    return id;
  };
  const report = await addReport(visitor);
  const words = { reason: 'fake', note: 'The label is not real' } as const;
  const addNotice = async (person: Person) => {
    const id = randomUUID();
    const values = { id, userId: person.id, madeBy: admin.id, kind: 'warning', ...words } as const;
    await db.insert(notices).values(values);
    return id;
  };
  const [shown, removed] = [
    await api.addItem(theirs.sellerId, live),
    await api.addItem(theirs.sellerId, live),
  ];
  const taken = { removedAt: new Date(), visibility: 'private' } as const;
  await db.update(items).set(taken).where(eq(items.id, removed));
  const why = { ...words, kind: 'item_removed', itemId: removed, about: 'A card' } as const;
  await db.insert(notices).values({ ...why, userId: theirs.owner.id, madeBy: admin.id });
  // The collection of the other seller. One of its cards is taken down, and only they know that it is there.
  const inCollectionSince = new Date();
  await api.addItem(theirs.sellerId, { inCollectionSince });
  const collected = await api.addItem(theirs.sellerId, { inCollectionSince });
  const takenDown = await api.addItem(theirs.sellerId, { inCollectionSince, ...taken });
  const isShown = { collectionShownAt: new Date() };
  await db.update(users).set(isShown).where(eq(users.id, theirs.owner.id));
  const [correctCard, joinCard, intoCard] = [
    await api.addCard(),
    await api.addCard(),
    await api.addCard(),
  ];
  const right = { sport: 'golf', brand: 'Upper Deck', year: '2001', setName: 'Golf' };

  const joiner = await api.addPerson();
  const buyers = {
    offer: await addOnline(),
    counter: { offerId: await addCounter() },
    accept: { offerId: await addCounter() },
  };
  const mySeller = { foreign: [theirs.sellerId], own: mine.sellerId };
  const hiddenOrTheirs = [theirItem, theirHidden];
  const [mySlab, theirSlab] = [
    await api.addItem(mine.sellerId, slab),
    await api.addItem(theirs.sellerId, slab),
  ];

  const all: Record<string, Omit<Row, 'who'> & { who?: Person }> = {
    'POST /v1/items body cardId': { foreign: [hiddenCard], own: card },
    'POST /v1/items body sealedProductId': { foreign: [hiddenBox], own: box },
    'POST /v1/me/collection body cardId': { foreign: [hiddenCard], own: card },
    'POST /v1/me/collection body sealedProductId': { foreign: [hiddenBox], own: box },
    'POST /v1/items body sellerId': { ...mySeller, body: { cardId: card } },
    'PATCH /v1/items/{itemId} body cardId': {
      foreign: [hiddenCard],
      own: card,
      path: { itemId: await api.addItem(mine.sellerId) },
      body: { version: 1 },
    },
    'PATCH /v1/items/{itemId} body sealedProductId': {
      foreign: [hiddenBox],
      own: box,
      path: { itemId: await api.addItem(mine.sellerId, { cardId: null, sealedProductId: box }) },
      body: { version: 1 },
    },
    'GET /v1/items query sellerId': mySeller,
    'POST /v1/items/bulk body itemIds[]': {
      foreign: hiddenOrTheirs,
      own: myItem,
      body: (id) => ({ itemIds: [id], visibility: 'live' }),
    },
    'POST /v1/items/bulk body sellerId': {
      ...mySeller,
      body: { itemIds: [myItem], visibility: 'live' },
    },
    'POST /v1/items/import query sellerId': {
      ...mySeller,
      body: () => `Card ID,Price\n${card},5`,
    },
    'POST /v1/items/import column cardId': {
      foreign: [hiddenCard],
      own: card,
      body: (id) => `Card ID,Price\n${id},6`,
    },
    'POST /v1/items/import column sealedProductId': {
      foreign: [hiddenBox],
      own: box,
      body: (id) => `Sealed Product ID,Price\n${id},5`,
    },
    'POST /v1/scan/cert body sellerId': { ...mySeller, body: { code: '84512277', grader: 'PSA' } },
    'POST /v1/scan/upc body sellerId': { ...mySeller, body: { code: '887521124350' } },
    'POST /v1/items/{itemId}/photos/{photoId}/uploaded path photoId': {
      ...(await addPhotos({ status: 'waiting', rendering: 0 })),
      body: {},
    },
    'PATCH /v1/items/{itemId}/photos/{photoId} path photoId': {
      ...(await addPhotos({ originalType: 'image/jpeg' })),
      body: { corners: null },
    },
    'POST /v1/items/{itemId}/photos/{photoId}/confirm path photoId': {
      ...(await addPhotos({ checks: { ...found, warnings: [], numbers: [] } })),
      body: { certNumber: '84512277' },
    },
    'POST /v1/items/{itemId}/photos/{photoId}/white path photoId': await addPhotos({
      originalType: 'image/jpeg',
      corners: [
        [10, 10],
        [90, 12],
        [88, 170],
        [9, 168],
      ],
    }),
    'DELETE /v1/items/{itemId}/photos/{photoId} path photoId': await addPhotos({}),

    'GET /v1/cards query after': {
      foreign: [hiddenCard],
      // Equal cards come in the order of their ids, and one has to follow.
      own: card < otherCard ? card : otherCard,
      query: 'q=ohtani&limit=1',
    },
    'GET /v1/cards/{cardId} path cardId': { foreign: [hiddenCard], own: card },
    'GET /v1/cards/{cardId}/market path cardId': { foreign: [hiddenCard], own: card },
    'GET /v1/cards/{cardId}/comps path cardId': { foreign: [hiddenCard], own: card },
    'GET /v1/cards/{cardId}/comps query after': {
      foreign: [hiddenSale, elsewhere],
      own: lastSale,
      path: { cardId: card },
    },
    'GET /v1/items/{itemId}/comps path itemId': { foreign: hiddenOrTheirs, own: myItem },
    'GET /v1/items/{itemId}/comps query after': {
      foreign: [hiddenSale, elsewhere],
      own: lastSale,
      path: { itemId: await api.addItem(mine.sellerId, { cardId: card }) },
    },
    'POST /v1/items/{itemId}/cert-check path itemId': {
      foreign: [theirSlab, ...hiddenOrTheirs],
      own: mySlab,
    },
    'GET /v1/feed query after': { foreign: [hiddenSale], own: lastSale },
    'GET /v1/boxes/{boxId}/market path boxId': { foreign: [hiddenBox], own: box },
    'GET /v1/cards/{cardId}/sales-history path cardId': {
      foreign: [hiddenCard],
      own: card,
      query: 'range=1y&raw=true',
    },
    'GET /v1/boxes/{boxId}/sales-history path boxId': {
      foreign: [hiddenBox],
      own: box,
      query: 'range=1y',
    },
    'GET /v1/listings query cardId': { foreign: [hiddenCard], own: card },
    'GET /v1/listings query sealedProductId': { foreign: [hiddenBox], own: box },
    'GET /v1/listings query boothId': { foreign: [notShown], own: booth },
    'GET /v1/listings/{itemId} path itemId': { foreign: [theirHidden], own: theirItem },
    'GET /v1/booths/{boothId} path boothId': { foreign: [notShown], own: booth },
    'GET /v1/collections/{handle} query after': {
      foreign: [takenDown, theirHidden],
      own: collected,
      path: { handle: theirs.owner.handle },
    },
    'GET /v1/sellers/{handle}/ratings query after': {
      foreign: [lateRating, ratingOfOthers],
      own: rating,
      path: { handle: theirs.owner.handle },
    },

    'GET /v1/seller/booths query sellerId': mySeller,
    'POST /v1/shows/{showId}/booths body sellerId': {
      ...mySeller,
      path: { showId: show },
      body: { tableNumber: '2', dates: [date] },
    },
    'PATCH /v1/shows/{showId}/booths/{boothId} path boothId': {
      foreign: [booth, notShown],
      own: invited,
      path: { showId: myShow },
      body: { decision: 'refuse' },
    },
    'POST /v1/invites/{inviteId}/accept path inviteId': {
      foreign: [await api.addInvite(theirs.sellerId, 'somebody@example.com')],
      own: await api.addInvite(theirs.sellerId, joiner.email ?? ''),
      who: joiner,
    },

    'POST /v1/items/{itemId}/offers path itemId': {
      foreign: [theirHidden],
      own: await addOnline(),
      body: { ...online, paymentMethodId: myPayment },
    },
    'POST /v1/items/{itemId}/offers body paymentMethodId': {
      foreign: [theirPayment],
      own: myPayment,
      path: { itemId: buyers.offer },
      body: online,
    },
    'POST /v1/offers/{offerId}/accept body paymentMethodId': {
      foreign: [theirPayment],
      own: myPayment,
      path: buyers.accept,
    },
    'POST /v1/offers/{offerId}/counter body paymentMethodId': {
      foreign: [theirPayment],
      own: myPayment,
      path: buyers.counter,
      body: { amountCents: 1_500 },
    },
    'DELETE /v1/me/payment-methods/{paymentMethodId} path paymentMethodId': {
      foreign: [theirPayment],
      own: myOtherPayment,
    },
    'GET /v1/deals query sellerId': { ...mySeller, query: 'tab=pending' },
    'POST /v1/items/{itemId}/mark-sold body offerId': {
      foreign: [theirOffer, theirHold.offerId],
      own: myHold.offerId,
      path: { itemId: myHold.itemId },
      body: { clientId: randomUUID(), priceCents: 500, showId: null },
    },
    'GET /v1/sales query sellerId': { ...mySeller, query: 'as=seller' },
    'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded path evidenceId': {
      foreign: [await addEvidence(theirPurchase, theirBuyer.id)],
      own: await addEvidence(myPurchase, me.id),
      path: { saleId: myPurchase },
    },

    'POST /v1/bids body cardId': {
      foreign: [hiddenCard],
      own: await api.addCard(),
      body: { ...bid, slab: SLAB },
    },
    'POST /v1/bids body sealedProductId': { foreign: [hiddenBox], own: box, body: bid },
    'POST /v1/bids body paymentMethodId': {
      foreign: [theirPayment],
      own: myPayment,
      body: { ...bid, cardId: await api.addCard(), slab: SLAB },
    },
    'POST /v1/bids body replacesBidId': {
      foreign: [theirBid],
      own: myBid,
      body: { ...bid, cardId: wanted, slab: SLAB, amountCents: 1_500 },
    },
    'POST /v1/bids/{bidId}/accept body itemId': {
      foreign: [theirCopy, theirPrivateCopy, theirHidden],
      own: myCopy,
      path: { bidId: bidForMe },
    },
    'GET /v1/seller/bids query sellerId': mySeller,
    'GET /v1/seller/sold-lately query sellerId': {
      ...mySeller,
      query: 'timeZone=America/Chicago',
    },
    'GET /v1/seller/bids query itemId': {
      foreign: [theirCopy, theirPrivateCopy, theirHidden],
      own: await addCopy(mine.sellerId, asked),
    },

    'POST /v1/threads body itemId': {
      foreign: [theirHidden],
      own: await addOnline(),
      body: { body: 'Is it still there?' },
    },
    'GET /v1/threads query sellerId': { ...mySeller, query: 'side=selling' },
    'GET /v1/threads query itemId': {
      foreign: hiddenOrTheirs,
      own: myItem,
      query: 'side=selling',
    },
    'POST /v1/blocks body threadId': {
      foreign: [theirThread.threadId],
      own: (await addThread(await api.addItem(mine.sellerId), mine.sellerId, visitor.id)).threadId,
    },
    'POST /v1/reports body itemId': {
      foreign: [theirHidden],
      own: theirItem,
      body: { reason: 'fake' },
    },
    'POST /v1/reports body messageId': {
      foreign: [theirThread.messageId],
      own: myThread.messageId,
      body: { reason: 'abuse' },
    },
    'POST /v1/reports body ratingId': {
      foreign: [lateRating],
      own: rating,
      body: { reason: 'abuse' },
    },

    'POST /v1/me/notices/{noticeId}/answer path noticeId': {
      foreign: [await addNotice(theirBuyer)],
      own: await addNotice(me),
      body: { text: 'It is real' },
    },
    'POST /v1/notifications/read body about': { foreign: [theirOffer, theirThread.threadId] },
    'POST /v1/notifications/read body seen[].id': {
      foreign: [theirOffer],
      body: (id) => ({ seen: [{ id, count: 1 }] }),
    },
    'POST /v1/wants body cardId': { foreign: [hiddenCard], own: await api.addCard() },
    'GET /v1/wants/matches query wantId': {
      foreign: [await say(theirBuyer, '/wants', { cardId: card })],
      own: await say(me, '/wants', { cardId: card }),
    },
    'POST /v1/follows body itemId': { foreign: [theirHidden], own: theirItem },

    'POST /v1/admin/reports/{reportId}/decision body reportIds[]': {
      foreign: [await addReport(joiner)],
      own: report,
      who: admin,
      path: { reportId: report },
      body: (id) => ({ reportIds: [id], decision: 'none' }),
    },
    'GET /v1/admin/items/{itemId} path itemId': {
      foreign: [theirHidden],
      own: theirItem,
      who: admin,
    },
    'POST /v1/admin/items/{itemId}/removal path itemId': {
      foreign: [theirHidden],
      own: shown,
      who: admin,
      body: words,
    },
    'DELETE /v1/admin/items/{itemId}/removal path itemId': {
      foreign: [theirHidden],
      own: removed,
      who: admin,
      body: { note: 'It is real' },
    },
    'GET /v1/admin/cards/{cardId} path cardId': { foreign: [hiddenCard], own: card, who: admin },
    'PATCH /v1/admin/cards/{cardId} path cardId': {
      foreign: [hiddenCard],
      own: correctCard,
      who: admin,
      body: { ...right, player: 'Tiger Woods', oldNameExists: true },
      moreQueries: 2,
    },
    'POST /v1/admin/cards/{cardId}/join path cardId': {
      foreign: [hiddenCard],
      own: joinCard,
      who: admin,
      body: { intoCardId: intoCard, oldNameExists: true },
      moreQueries: 2,
    },
    'POST /v1/admin/cards/{cardId}/join body intoCardId': {
      foreign: [hiddenCard],
      own: intoCard,
      who: admin,
      path: { cardId: await api.addCard() },
      body: { oldNameExists: true },
    },
  };
  return Object.fromEntries(
    Object.entries(all).map(([field, row]) => [field, { who: me, ...row }]),
  );
}
