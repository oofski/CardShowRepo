import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  auditLog,
  blocks,
  booths,
  cardJoins,
  certLookups,
  changeRequests,
  chargebacks,
  disputeEvidence,
  disputes,
  expenses,
  follows,
  graderCalls,
  itemImports,
  items,
  itemWatchers,
  messages,
  moneyMoves,
  notices,
  notifications,
  pushDevices,
  ratings,
  reports,
  sales,
  sealedProducts,
  sellerAccounts,
  shipments,
  type shows,
  subscriptions,
  threads,
  users,
  waitlist,
  wantedCards,
  wantItems,
  wantMatches,
  webhookEvents,
} from '@app/db';
import { type CardIdentity, photoKeys, type SaleState, type Visibility } from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { AT_BOOTH, DAY, startTestApi, type TestApi } from './test-api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
});
afterEach(() => {
  api.storage.mode = 'ok';
  api.reportError.mockClear();
  vi.restoreAllMocks();
});
afterAll(() => api.close());

interface Tile {
  id: string;
  visibility: string;
  slab: { grader: string; grade: string; certNumber?: string } | null;
  price: { state: string; cents: number | null };
  ships: boolean;
  isOnHold: boolean;
  seller: { handle: string };
  booths: { id: string; tableNumber: string | null; isConfirmed: boolean; show: { id: string } }[];
  photo: { large: string; thumbnail: string } | null;
}
interface Page {
  listings: Tile[];
  total: { count: number; isMore: boolean };
  corrections: unknown[];
  next: string | null;
}
type Filter = Record<string, string | number>;

const pathOf = (filter: Filter) => {
  const values = Object.entries(filter).map(([key, value]) => [key, String(value)]);
  return `/v1/listings?${new URLSearchParams(values).toString()}`;
};
const get = (path: string) => api.call(undefined, 'GET', path);
async function search(filter: Filter): Promise<Page> {
  const response = await get(pathOf(filter));
  expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store']);
  return response.json<Page>();
}
const idsOf = async (filter: Filter) => (await search(filter)).listings.map((one) => one.id).sort();
const show = async (itemId: string) =>
  (await get(`/v1/listings/${itemId}`)).json<Tile & { photos: { kind: string }[] }>();
const readCursor = (cursor: string | null) => Buffer.from(cursor ?? '', 'base64url').toString();

const SORTS = ['recommended', 'newest', 'price_low', 'price_high'];
const SLAB = { grader: 'PSA', certNumber: '84512277', grade: '9' } as const;

async function addSeller(account?: Parameters<TestApi['addPerson']>[1]) {
  const owner = await api.addPerson({}, { verificationLevel: 2, ...account });
  return { owner, handle: owner.handle, sellerId: await api.addSeller(owner) };
}
const suspend = (handle: string) =>
  api.db.update(users).set({ status: 'suspended' }).where(eq(users.handle, handle));

/** The words after the first | are not public in a listing. Every column of every table stands here. */
const COLUMNS: Record<string, string> = {
  users:
    'handle display_name | id created_at updated_at email email_confirmed_at phone phone_confirmed_at verification_level trusted_at is_admin admin_revoked_at status age_confirmed_at age_confirmed terms_agreed terms_agreed_at provider_customer_id signed_out_at collection_shown_at collection_offers_off_at',
  seller_accounts:
    '| id created_at updated_at owner_user_id plan granted_plan provider_account_id payouts_enabled payouts_need billing_customer_id provider_version provider_checked_at is_shop',
  seller_members: '| id created_at updated_at seller_id user_id role',
  seller_invites: '| id created_at updated_at seller_id email expires_at accepted_at revoked_at',
  cards:
    'id sport brand year set_name insert_name card_number variation parallel player is_autograph is_rookie | created_at updated_at identity_key seller_id search_words extra_words maker_code source created_by',
  sealed_products:
    'id upc sport brand year name box_type | created_at updated_at seller_id search_words source created_by',
  // The price of a teaser and the number of a slab in a list have tests of their own below.
  items:
    'id card_id sealed_product_id serial grader grade cert_number price_cents currency visibility ships first_listed_at | created_at updated_at seller_id cost_cents sale_state version removed_at in_collection_since collection_offers_off_at',
  item_photos:
    'id kind rendering item_id | created_at updated_at status problem corners settings checks confirmed_cert original_type stored_bytes',
  item_imports: '| id created_at updated_at seller_id user_id file_hash item_count',
  cert_lookups: '| id created_at updated_at grader cert_number status record',
  grader_calls: '| id created_at updated_at grader day count',
  // Only what a cursor holds, and the other columns repeat what the items have.
  listings: 'item_id extra_words year price_cents listed_at recommended_at | seller_id words',
  shows:
    'id name starts_at ends_at time_zone | created_at updated_at venue city region days website organizer_user_id cancelled_at version',
  booths: 'id show_id table_number status | created_at updated_at seller_id show_agrees',
  // Whether an item is held shows, and nothing else of a deal. The ids are those of public items and shows.
  offers:
    'item_id | id created_at updated_at seller_id buyer_id seller_user_id payment_method_ref made_by parent_offer_id item_title channel amount_cents currency shipping_paid_by shipping_cents status expired_because expires_at bid_id in_collection',
  reservations:
    'item_id | id created_at updated_at buyer_id offer_id expires_at released_at release_reason',
  sales:
    'item_id show_id | id created_at updated_at seller_id sold_by buyer_id offer_id channel state payment_state payment_problem due_at sold_at completed_at ended_because price_cents currency shipping_paid_by shipping_cents processing_cents app_fee_cents charged_cents seller_cents ship_to_id is_anonymous',
  addresses:
    '| id created_at updated_at user_id name line1 line2 city region postal_code country replaced_at',
  money_moves:
    '| id created_at updated_at sale_id kind amount_cents currency status payment_method_ref provider_ref attempt problem',
  chargebacks:
    '| id created_at updated_at sale_id provider_ref status is_refundable amount_cents currency reason respond_by',
  shipments:
    '| id created_at updated_at sale_id direction carrier tracking_number signature_required shipped_at delivered_at delivered_by replaced_at',
  disputes:
    '| id created_at updated_at sale_id reason note status answer answer_note return_to_id decision decided_by decision_note closed_at',
  dispute_evidence: '| id created_at updated_at sale_id user_id side status problem',
  // Only the average, and how many there are.
  ratings:
    'stars | id created_at updated_at sale_id side rater_id ratee_id comment visible_at removed_at',
  subscriptions:
    '| id created_at updated_at seller_id plan price_cents currency state checkout_expires_at provider_checkout_id provider_subscription_id period_ends_at ends_at past_due_since',
  webhook_events: '| id created_at updated_at provider event_id type about object_ref processed_at',
  expenses: 'show_id | id created_at updated_at seller_id spent_on amount_cents currency note',
  threads:
    'item_id | id created_at updated_at seller_id buyer_id about message_count last_message_at',
  messages: '| id created_at updated_at thread_id sender_id number body',
  blocks: '| id created_at updated_at blocker_id blocked_id',
  reports:
    'subject_id | id created_at updated_at reporter_id subject reported_user_id reason note listing closed_at decision decided_by notice_id',
  audit_log: '| id created_at updated_at actor_id action entity entity_id before after',
  // The card and the grade are those of public items.
  bids: 'card_id sealed_product_id grader grade | id created_at updated_at buyer_id title amount_cents currency is_anonymous payment_method_ref status ended_because expires_at ended_at told_at',
  card_joins: 'into_card_id | id created_at updated_at identity_key made_by',
  follows:
    'show_id item_id | id created_at updated_at user_id seller_id item_title item_seller_id told_until low_price_cents first_price_cents known_as_other known_as_teaser currency',
  notices:
    'item_id | id created_at updated_at user_id kind reason note rating_id about made_by status answer answered_at decided_by decision_note decided_at',
  notifications:
    '| id created_at updated_at user_id kind seller_id group_id ref_id count happened_at read_at send_at sent_at',
  push_devices: '| id created_at updated_at user_id endpoint p256dh auth',
  want_items:
    '| id created_at updated_at user_id product_key card copy grader grade max_price_cents currency',
  want_matches: 'item_id | id created_at updated_at want_id',
  item_watchers: 'item_id people | counted_on',
  // Without what they want, only that they do.
  wanted_cards: 'grader grade people sold change_bps player | product_key',
  waitlist: '| id created_at updated_at email phone sells buys runs_shows place',
  change_requests: '| id created_at updated_at made_by text place state version answer',
  test_pairs: '| admin_user_id buyer_id seller_id created_at updated_at',
};

describe('what a listing never tells', () => {
  /** One of everything, with values that are easy to find in every column that is not public. */
  async function createEverything() {
    const at = (year: number) => new Date(`${year}-02-03T04:05:06.789Z`);
    const seller = await addSeller({
      displayName: 'Open Name',
      emailConfirmedAt: at(1991),
      phoneConfirmedAt: at(1992),
      trustedAt: at(1993),
      ageConfirmedAt: at(1994),
      termsAgreed: '1970-02-03',
      termsAgreedAt: at(1969),
      signedOutAt: at(1990),
      collectionShownAt: at(1989),
      collectionOffersOffAt: at(1984),
    });
    const { owner, sellerId } = seller;
    const staff = await api.addPerson({}, { displayName: 'Hidden Helper' });
    await api.addStaff(sellerId, staff);
    await api.addInvite(sellerId, 'hidden-invite@example.com', { expiresAt: at(2091) });
    await api.db.execute(
      sql`update app.seller_accounts set provider_account_id = 'acct_hidden' where id = ${sellerId}`,
    );
    const cardId = await api.addCard({
      identityKey: 'hidden|identity',
      makerCode: 'CMP987654',
      source: 'hidden source',
      createdBy: staff.id,
      isAutograph: true,
      isRookie: true,
    });
    const add = (values: Partial<typeof items.$inferInsert>) =>
      api.addItem(sellerId, { cardId, costCents: 987_654_321, version: 87_654_321, ...values });
    const live = await add({
      visibility: 'live',
      ships: true,
      priceCents: 12_345,
      serial: '12/99',
      inCollectionSince: at(1988),
      collectionOffersOffAt: at(1983),
      ...SLAB,
    });
    await add({ visibility: 'next_show', serial: '/50' });
    await add({ visibility: 'teaser', priceCents: 408_598_765 });
    const heldId = await add({ visibility: 'live', priceCents: 500 });
    await api.holdItem(heldId);
    const privateId = await api.addItem(sellerId, {
      cardId: await api.addCard({ player: 'Hidden Player', sellerId, source: 'seller' }),
      priceCents: 7_654_321,
      serial: '7/777',
      grader: 'SGC',
      certNumber: '7654321',
      grade: '10',
    });
    const soldId = await add({ visibility: 'live', saleState: 'completed', serial: '8/888' });
    const [box] = await api.db
      .insert(sealedProducts)
      .values({
        upc: '00887521124350',
        sport: 'baseball',
        brand: 'Topps',
        year: '2024',
        name: 'Chrome',
        boxType: 'blaster',
        searchWords: ['topps', 'hiddenword'],
        source: 'hidden box list',
        createdBy: staff.id,
      })
      .returning({ id: sealedProducts.id });
    if (box === undefined) throw new Error('no box');
    const boxItem = { cardId: null, sealedProductId: box.id, costCents: 987_654_321 };
    await api.addItem(sellerId, { ...boxItem, visibility: 'live' });
    for (const values of [
      { kind: 'front', originalType: 'image/hidden', storedBytes: 87_654_321 },
      { kind: 'other', status: 'rejected', rendering: 0, problem: 'hidden problem' },
    ] as const) {
      const photoId = await api.addPhoto(live, { confirmedCert: 'hidden cert', ...values });
      const keys = photoKeys(photoId, 1);
      const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
      for (const key of [keys.large, keys.thumbnail, keys.original])
        api.storage.files.set(key, file);
    }
    const website = 'https://hidden.example.com';
    const showId = await api.addShow({ organizerUserId: staff.id, website, venue: 'Hidden Hall' });
    const boothId = await api.addBooth(showId, sellerId, { tableNumber: '214' });
    const suspended = await addSeller({ displayName: 'Hidden Suspended' });
    await suspend(suspended.handle);
    const goneId = await api.addItem(suspended.sellerId, { visibility: 'live' });
    const [ids, hash] = [{ sellerId, userId: staff.id }, 'hidden-hash'];
    await api.db.insert(itemImports).values({ ...ids, fileHash: hash, itemCount: 87_654_321 });
    await api.db.insert(certLookups).values({
      grader: 'SGC',
      certNumber: '7654321',
      status: 'inactive',
      record: { label: 'hidden label' },
    });
    await api.db
      .insert(graderCalls)
      .values({ grader: 'PSA', day: '1995-06-07', count: 87_654_321 });
    await api.db
      .insert(auditLog)
      .values({ actorId: owner.id, action: 'hidden.action', entity: 'item', entityId: privateId });
    const buyer = await api.addPerson({}, { displayName: 'Hidden Buyer' });
    const offer = { itemId: live, sellerId, buyerId: buyer.id };
    const terms = { itemTitle: 'hidden title', amountCents: 87_654_321, expiresAt: at(2092) };
    const offerId = await api.addOffer(live, { ...offer, ...terms });
    const sale = { itemId: soldId, sellerId, soldBy: staff.id, buyerId: buyer.id, offerId, showId };
    await api.db.insert(sales).values({
      ...AT_BOOTH,
      ...sale,
      id: randomUUID(),
      soldAt: at(1998),
      completedAt: at(1989),
      priceCents: 87_654_321,
    });
    const secrets = { name: 'hidden name', line1: 'hidden street', line2: 'hidden door' };
    const place = { ...secrets, city: 'hidden city', region: 'hidden region', postalCode: '98765' };
    const shipToId = await api.addAddress(buyer.id, { ...place, replacedAt: at(1988) });
    const onlineId = await add({ visibility: 'live' });
    const { saleId } = await api.addOnlineSale(onlineId, {
      state: 'reserved',
      paymentState: 'failed',
      paymentProblem: 'confirm',
      buyerId: buyer.id,
      dueAt: at(2091),
      priceCents: 876_543_210,
      shippingPaidBy: 'buyer',
      shippingCents: 87_654_321,
      processingCents: 76_543_210,
      appFeeCents: 65_432_100,
      shipToId,
    });
    const money = { amountCents: 54_321_098, currency: 'USD' as const };
    await api.db
      .insert(moneyMoves)
      .values({ saleId, kind: 'refund', ...money, attempt: 76_543, problem: 'hidden_problem' });
    await api.db.insert(chargebacks).values({
      saleId,
      providerRef: 'hidden_chargeback',
      status: 'open',
      isRefundable: true,
      ...money,
      reason: 'hidden_reason',
      respondBy: at(2090),
    });
    await api.db.insert(shipments).values({
      saleId,
      direction: 'to_buyer',
      carrier: 'ups',
      trackingNumber: 'HIDDEN1Z999',
      signatureRequired: true,
      shippedAt: at(1987),
      deliveredAt: at(1986),
      deliveredBy: 'deadline',
      replacedAt: at(1985),
    });
    await api.db.insert(disputes).values({
      saleId,
      reason: 'wrong_item',
      note: 'hidden note of the buyer',
      status: 'closed',
      answer: 'contest',
      answerNote: 'hidden note of the seller',
      returnToId: shipToId,
      decision: 'not_returned',
      decidedBy: owner.id,
      decisionNote: 'hidden note of an admin',
      closedAt: at(1984),
    });
    await api.db
      .insert(disputeEvidence)
      .values({ saleId, userId: buyer.id, side: 'buyer', problem: 'hidden problem' });
    const rating = { saleId, stars: 4, comment: 'hidden comment', visibleAt: at(1979) };
    await api.db.insert(ratings).values([
      { ...rating, side: 'buyer', raterId: buyer.id, rateeId: owner.id },
      { ...rating, side: 'seller', raterId: owner.id, rateeId: buyer.id, removedAt: at(1983) },
    ]);
    await api.db.insert(subscriptions).values({
      sellerId,
      plan: 'team',
      priceCents: 43_210_987,
      state: 'past_due',
      checkoutExpiresAt: at(2088),
      providerCheckoutId: 'hidden_checkout',
      providerSubscriptionId: 'hidden_subscription',
      periodEndsAt: at(2087),
      endsAt: at(2086),
      pastDueSince: at(1982),
    });
    await api.db.insert(webhookEvents).values({
      provider: 'stripe',
      eventId: 'hidden_event',
      type: 'hidden.type',
      about: 'payment',
      objectRef: 'hidden_object',
      processedAt: at(1981),
    });
    await api.db
      .update(users)
      .set({ providerCustomerId: 'hidden_customer' })
      .where(eq(users.id, owner.id));
    await api.db
      .update(sellerAccounts)
      .set({
        grantedPlan: 'corporate',
        payoutsNeed: 'support',
        billingCustomerId: 'hidden_billing',
        providerVersion: 87_654_322,
        providerCheckedAt: at(1980),
      })
      .where(eq(sellerAccounts.id, sellerId));
    const expense = { spentOn: '1995-06-08', amountCents: 87_654_321, note: 'hidden expense' };
    await api.db.insert(expenses).values({ sellerId, showId, ...expense });
    const [thread] = await api.db
      .insert(threads)
      .values({ ...offer, about: 'hidden subject', messageCount: 1, lastMessageAt: at(1999) })
      .returning({ id: threads.id });
    if (thread === undefined) throw new Error('no thread');
    const message = { threadId: thread.id, senderId: buyer.id, number: 1, body: 'hidden message' };
    await api.db.insert(messages).values(message);
    await api.db.insert(blocks).values({ blockerId: buyer.id, blockedId: owner.id });
    await api.db.insert(reports).values({
      reporterId: buyer.id,
      subject: 'item',
      subjectId: live,
      reportedUserId: owner.id,
      reason: 'other',
      note: 'hidden note',
      listing: { title: 'hidden listing of a report' },
    });
    const bid = {
      buyerId: buyer.id,
      cardId,
      grader: SLAB.grader,
      grade: SLAB.grade,
      title: 'hidden title of a bid',
      amountCents: 65_432_109,
      paymentMethodRef: 'hidden_card_of_a_bid',
    };
    await api.addBid({ ...bid, isAnonymous: true, expiresAt: at(2089), toldAt: at(1978) });
    await api.addBid({
      ...bid,
      isAnonymous: false,
      status: 'withdrawn',
      endedBecause: 'replaced',
      expiresAt: at(2085),
      endedAt: at(1977),
    });
    await api.db.insert(cardJoins).values({
      id: randomUUID(),
      intoCardId: cardId,
      identityKey: 'hidden|joined|identity',
      madeBy: owner.id,
    });
    await api.db.insert(follows).values([
      {
        userId: buyer.id,
        itemId: live,
        itemTitle: 'hidden followed item',
        itemSellerId: sellerId,
        lowPriceCents: 54_321_099,
        firstPriceCents: 54_321_077,
      },
      { userId: buyer.id, sellerId, toldUntil: at(1976) },
    ]);
    await api.db.insert(notices).values({
      userId: owner.id,
      kind: 'item_removed',
      reason: 'stolen',
      note: 'hidden note of a notice',
      itemId: live,
      about: 'hidden item of a notice',
      madeBy: staff.id,
      status: 'kept',
      answer: 'hidden answer',
      answeredAt: at(1975),
      decidedBy: staff.id,
      decisionNote: 'hidden decision',
      decidedAt: at(1974),
    });
    await api.db.insert(notifications).values({
      userId: owner.id,
      kind: 'offer_received',
      sellerId,
      groupId: randomUUID(),
      refId: randomUUID(),
      count: 87_654_323,
      happenedAt: at(1973),
      readAt: at(1972),
      sentAt: at(1971),
    });
    await api.db.insert(pushDevices).values({
      userId: owner.id,
      endpoint: 'https://fcm.googleapis.com/hidden-phone',
      p256dh: 'hidden-key-of-a-phone',
      auth: 'hidden-secret-of-a-phone',
    });
    const wanted = { sport: 'baseball', brand: 'hidden brand' } as unknown as CardIdentity;
    const [want] = await api.db
      .insert(wantItems)
      .values({
        userId: buyer.id,
        productKey: 'hidden|wanted',
        card: wanted,
        copy: 'any',
        maxPriceCents: 43_210_988,
      })
      .returning({ id: wantItems.id });
    if (want === undefined) throw new Error('no want');
    await api.db.insert(wantMatches).values({ wantId: want.id, itemId: live });
    const waiting = {
      email: 'hidden-waiter@example.com',
      phone: '+12025550187',
      place: 'Hiddenville',
    };
    await api.db.insert(waitlist).values({ ...waiting, sells: true, buys: true, runsShows: true });
    const wish = { madeBy: owner.id, text: 'hidden wish of the owner', place: 'both' as const };
    await api.db
      .insert(changeRequests)
      .values({ ...wish, state: 'live', version: '9.8.7', answer: 'hidden answer' });
    Object.assign(businessConfig.watchers, { since: '1985-02-03' }); // or the number would be in no answer
    await api.db.insert(itemWatchers).values({ itemId: live, people: 3, countedOn: '1986-02-03' });
    await api.db
      .insert(wantedCards)
      .values({ productKey: 'hidden|wanted', player: 'Shohei Ohtani', people: 10 });
    // These three are made of the others, and have no time of their own.
    const made = new Set(['listings', 'item_watchers', 'wanted_cards']);
    for (const table of Object.keys(COLUMNS).filter((name) => !made.has(name))) {
      await api.database.query(
        `update app.${table} set created_at = '1996-02-03T04:05:06.789123Z', updated_at = '1997-02-03T04:05:06.789123Z'`,
      );
    }
    return { ...seller, live, showId, boothId, notPublic: [privateId, soldId, goneId] };
  }

  it('has a rule for every column of every table', async () => {
    const rows = await api.database.query(
      `select table_name || '.' || column_name as name from information_schema.columns
       join information_schema.tables using (table_schema, table_name)
       where table_schema = 'app' and table_type = 'BASE TABLE'`,
    );
    const known = Object.entries(COLUMNS).flatMap(([table, columns]) =>
      columns
        .split(/[ |]+/)
        .filter(Boolean)
        .map((column) => `${table}.${column}`),
    );
    expect(new Set(known)).toEqual(new Set(rows.map((row) => row['name'])));
  });

  it('shows no hidden value in any answer, whatever the filter and the order', async () => {
    const { live, handle, showId, boothId, notPublic } = await createEverything();
    const filters: Filter[] = [
      {},
      { q: 'ohtani' },
      { q: 'topps chr' },
      { sport: 'baseball' },
      { graded: 'true' },
      { autograph: 'true' },
      { rookie: 'true' },
      { ships: 'true' },
      { priced: 'true' },
      { minPriceCents: 0 },
      { maxPriceCents: 1_000_000_000 },
      { minYear: 2024, maxYear: 2024 },
      { seller: handle },
      { showId },
      { boothId },
      { limit: 1 },
      { q: 'ohtany' },
    ];
    const answers: string[] = [];
    for (const filter of filters) {
      for (const sort of SORTS) {
        const path = pathOf({ ...filter, sort });
        for (let after = ''; ;) {
          const response = await get(after === '' ? path : `${path}&after=${after}`);
          const { listings, next } = response.json<Page>();
          expect(listings.length).toBeGreaterThan(0);
          answers.push(response.body, JSON.stringify(response.headers), readCursor(next));
          if (next === null) break;
          after = next;
        }
      }
    }
    const lists = answers.join('\n');
    expect(lists).toContain('"watchers":3');
    expect(lists).not.toContain(SLAB.certNumber);
    for (const itemId of notPublic) answers.push((await get(`/v1/listings/${itemId}`)).body);
    const page = await get(`/v1/listings/${live}`);
    expect(page.json<Tile>().slab?.certNumber).toBe(SLAB.certNumber);
    const all = [...answers, page.body].join('\n');

    const found: string[] = [];
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const hidden = columns.split('|')[1]?.trim().split(' ') ?? [];
      const rows = await api.database.query(`select to_jsonb(t) as row from app.${table} t`);
      for (const row of rows.map((one) => one['row'] as Record<string, unknown>)) {
        for (const column of hidden) {
          const value = row[column];
          const text = typeof value === 'string' ? value : JSON.stringify(value);
          // Shorter ones, such as true or team, also mean something else.
          if (value === null || text.length < 8) continue;
          const isTime = /^\d{4}-\d\d-\d\dT/.test(text);
          const forms = isTime ? [text.slice(0, 19), String(Date.parse(text))] : [text];
          if (forms.some((form) => all.includes(form))) found.push(`${table}.${column}: ${text}`);
        }
      }
    }
    expect(found).toEqual([]);
    for (const secret of [
      'idden',
      '408598765',
      '4085987.65',
      'CMP987654',
      '987654321',
      '7654321',
      '7/777',
      '8/888',
      '/original',
      ...notPublic,
    ]) {
      expect(all).not.toContain(secret);
    }
  });

  it('is the same for a teaser with another price or without one', async () => {
    const { sellerId, handle } = await addSeller();
    const cardId = await api.addCard({ player: 'Teaser Player' });
    const teaserId = await api.addItem(sellerId, { cardId, visibility: 'teaser' });
    for (const priceCents of [40_858, 40_860, null]) {
      await api.addItem(sellerId, { cardId, visibility: 'live', priceCents });
    }
    const filters: Filter[] = [
      {},
      { q: 'teaser player' },
      { priced: 'true' },
      { minPriceCents: 0 },
      { maxPriceCents: 408_598_765 },
      { minPriceCents: 408_598_765 },
      { minPriceCents: 408_598_765, maxPriceCents: 408_598_765 },
      { limit: 1 },
      { limit: 2 },
      { limit: 3 },
    ];
    const look = async () => {
      const answers = [(await get(`/v1/listings/${teaserId}`)).body];
      for (const filter of filters) {
        for (const sort of SORTS) {
          const page = await get(pathOf({ ...filter, sort, seller: handle }));
          answers.push(page.body, readCursor(page.json<Page>().next));
        }
      }
      return answers;
    };
    const before = await look();
    for (const priceCents of [0, 408_598_765, 1_000_000_000]) {
      await api.db.update(items).set({ priceCents }).where(eq(items.id, teaserId));
      expect(await look()).toEqual(before);
    }
    expect((await show(teaserId)).price).toEqual({ state: 'coming_soon', cents: null });
    expect(await idsOf({ seller: handle, minPriceCents: 0 })).toHaveLength(2);
  });

  it('gives one answer for everything that is not public', async () => {
    const { sellerId, handle } = await addSeller();
    const suspended = await addSeller();
    const live = { visibility: 'live', ...SLAB } as const;
    const takenDown = await api.addItem(sellerId, live);
    expect((await get(`/v1/listings/${takenDown}`)).statusCode).toBe(200);
    await api.db.update(items).set({ visibility: 'private' }).where(eq(items.id, takenDown));
    const hidden = [
      randomUUID(),
      takenDown,
      await api.addItem(sellerId),
      await api.addItem(suspended.sellerId, live),
      ...(await Promise.all(
        (['sold', 'shipped', 'delivered', 'completed'] as SaleState[]).map((saleState) =>
          api.addItem(sellerId, { ...live, saleState }),
        ),
      )),
    ];
    await suspend(suspended.handle);
    const answers = await Promise.all(
      hidden.map(async (itemId) => {
        const { statusCode, headers, body } = await get(`/v1/listings/${itemId}`);
        const { date: _date, 'x-request-id': requestId, ...rest } = headers;
        return { statusCode, rest, body: body.replace(String(requestId), '') };
      }),
    );
    expect(answers[0]?.statusCode).toBe(404);
    expect(answers[0]?.body).toContain('There is no such listing');
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(await search({ seller: handle })).toMatchObject({ listings: [], total: { count: 0 } });
  });

  it('answers for a suspended seller as for one who never existed', async () => {
    const { sellerId, handle } = await addSeller();
    const cardId = await api.addCard({ player: 'Onlyhere Zebrowski' });
    await api.addItem(sellerId, { cardId, visibility: 'live' });
    const showId = await api.addShow();
    const boothId = await api.addBooth(showId, sellerId);
    for (const filter of [{ seller: handle }, { showId }, { boothId }, { q: 'zebrowski' }]) {
      expect(await idsOf(filter)).toHaveLength(1);
    }
    await suspend(handle);
    const nothing = {
      listings: [],
      total: { count: 0, isMore: false },
      corrections: [],
      next: null,
    };
    for (const filter of [
      { seller: handle },
      { seller: 'nobody_here' },
      { showId },
      { showId: randomUUID() },
      { boothId },
      { boothId: randomUUID() },
      { q: 'zebrowski' },
      { q: 'zebrowsky' },
      { q: 'zebrowsky', seller: handle },
    ]) {
      expect(await search(filter)).toEqual(nothing);
    }
  });

  it('does not find a certificate, and says nothing about a private item with the same one', async () => {
    const { sellerId } = await addSeller();
    const slab = { grader: 'CGC', certNumber: '5551234567', grade: '9.5' } as const;
    const listed = await api.addItem(sellerId, { ...slab, visibility: 'live' });
    const twin = await api.addItem(sellerId, slab);
    for (const q of ['5551234567', 'cgc 5551234567', '#5551234567'])
      expect(await idsOf({ q })).toEqual([]);
    const withTwin = await show(listed);
    await api.db.delete(items).where(eq(items.id, twin));
    expect(await show(listed)).toEqual(withTwin);
  });
});

describe('a booth', () => {
  const addThree = async (sellerId: string) => {
    const [live, teaser, nextShow] = await Promise.all(
      (['live', 'teaser', 'next_show'] as Visibility[]).map((visibility) =>
        api.addItem(sellerId, { visibility, priceCents: 100 }),
      ),
    );
    if (live === undefined || teaser === undefined || nextShow === undefined) throw new Error();
    return { live, teaser, nextShow };
  };
  const inDays = (start: number, end: number) => ({
    startsAt: new Date(Date.now() + start * DAY),
    endsAt: new Date(Date.now() + end * DAY),
  });

  /** The booths that each item names, which have to be those whose filter finds it. */
  async function placesOf(itemIds: Record<string, string>, boothIds: Record<string, string>) {
    const places: Record<string, string[]> = {};
    for (const [name, itemId] of Object.entries(itemIds)) {
      const { booths: shown } = await show(itemId);
      const names = Object.keys(boothIds).filter((key) =>
        shown.some((one) => one.id === boothIds[key]),
      );
      expect(shown).toHaveLength(names.length);
      for (const [key, boothId] of Object.entries(boothIds)) {
        const [booth] = await api.db.select().from(booths).where(eq(booths.id, boothId));
        for (const filter of [{ boothId }, { showId: booth?.showId ?? '' }]) {
          const { listings, total } = await search(filter);
          expect(listings.some((one) => one.id === itemId)).toBe(names.includes(key));
          expect(total.count).toBe(listings.length);
        }
      }
      places[name] = names;
    }
    return places;
  }

  it('has the items for the next show only when it is the next one', async () => {
    const { sellerId } = await addSeller();
    const itemIds = await addThree(sellerId);
    expect(await placesOf(itemIds, {})).toEqual({ live: [], teaser: [], nextShow: [] });

    const later = await api.addBooth(await api.addShow(inDays(20, 22)), sellerId);
    expect(await placesOf(itemIds, { later })).toEqual({
      live: ['later'],
      teaser: ['later'],
      nextShow: ['later'],
    });

    const sooner = await api.addBooth(await api.addShow(inDays(5, 7)), sellerId);
    expect(await placesOf(itemIds, { sooner, later })).toEqual({
      live: ['sooner', 'later'],
      teaser: ['sooner', 'later'],
      nextShow: ['sooner'],
    });

    const overlapping = await api.addBooth(await api.addShow(inDays(6, 8)), sellerId);
    expect(await placesOf(itemIds, { sooner, overlapping, later })).toEqual({
      live: ['sooner', 'overlapping', 'later'],
      teaser: ['sooner', 'overlapping', 'later'],
      nextShow: ['sooner', 'overlapping'],
    });
  });

  it('counts only when the seller has agreed and the show is still to come', async () => {
    const { sellerId } = await addSeller();
    const itemIds = await addThree(sellerId);
    const add = async (
      times: ReturnType<typeof inDays>,
      status: typeof booths.$inferInsert.status,
      values: Partial<typeof shows.$inferInsert> = {},
    ) => api.addBooth(await api.addShow({ ...times, ...values }), sellerId, { status });
    const boothIds = {
      over: await add(inDays(-3, -1), 'confirmed'),
      cancelled: await add(inDays(1, 2), 'confirmed', { cancelledAt: new Date() }),
      invited: await add(inDays(2, 3), 'invited'),
      refused: await add(inDays(3, 4), 'refused'),
    };
    const none = { live: [], teaser: [], nextShow: [] };
    expect(await placesOf(itemIds, boothIds)).toEqual(none);

    await api.db.update(booths).set({ status: 'claimed' }).where(eq(booths.id, boothIds.invited));
    const accepted = { live: ['invited'], teaser: ['invited'], nextShow: ['invited'] };
    expect(await placesOf(itemIds, boothIds)).toEqual(accepted);
  });

  it('shows its table and the show, the next one first', async () => {
    const { sellerId, handle } = await addSeller();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const [later, times] = [inDays(20, 22), inDays(0, 1)];
    const laterId = await api.addShow({ name: 'Dallas Card Show', ...later });
    const laterBooth = await api.addBooth(laterId, sellerId, { status: 'claimed' });
    const showId = await api.addShow({ name: 'The National', ...times });
    const id = await api.addBooth(showId, sellerId, { status: 'confirmed', tableNumber: 'A12' });
    const expected = [
      {
        id,
        tableNumber: 'A12',
        isConfirmed: true,
        show: {
          id: showId,
          name: 'The National',
          startsAt: times.startsAt.toISOString(),
          endsAt: times.endsAt.toISOString(),
          timeZone: 'America/Chicago',
        },
      },
      {
        id: laterBooth,
        tableNumber: null,
        isConfirmed: false,
        show: {
          id: laterId,
          name: 'Dallas Card Show',
          startsAt: later.startsAt.toISOString(),
          endsAt: later.endsAt.toISOString(),
          timeZone: 'America/Chicago',
        },
      },
    ];
    expect((await show(itemId)).booths).toEqual(expected);
    expect((await search({ showId, seller: handle })).listings[0]?.booths).toEqual(expected);
    const { handle: stranger } = await addSeller();
    expect(await idsOf({ showId, seller: stranger })).toEqual([]);
    expect(await idsOf({ showId: await api.addShow(), boothId: id })).toEqual([]);
  });

  it('is never one of an item as it was before a change', async () => {
    const { sellerId, handle } = await addSeller();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const next = await api.addBooth(await api.addShow(inDays(5, 7)), sellerId);
    await api.addBooth(await api.addShow(inDays(20, 22)), sellerId);
    const ways = [
      () => show(itemId),
      async () => (await search({ seller: handle })).listings[0],
    ] as const;
    for (const ask of ways) {
      await api.db.update(items).set({ visibility: 'live' }).where(eq(items.id, itemId));
      // The answer has to stop where it first reads the item, and the item changes while it waits there.
      const { answer } = await api.db.transaction(async (tx) => {
        await tx.execute(sql`lock table app.items`);
        const waiting = ask();
        await vi.waitFor(async () => {
          const blocked = await api.database.query(
            `select pid from pg_stat_activity
             where datname = current_database() and wait_event_type = 'Lock'`,
          );
          expect(blocked).toHaveLength(1);
        }, 5_000);
        await tx.update(items).set({ visibility: 'next_show' }).where(eq(items.id, itemId));
        return { answer: waiting };
      });
      const { visibility, booths: shown } = (await answer) ?? {};
      expect([visibility, shown?.map((booth) => booth.id)]).toEqual(['next_show', [next]]);
    }
  });
});

describe('a listing', () => {
  it('is found by its id in capitals too', async () => {
    const { sellerId } = await addSeller();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    expect(await show(itemId.toUpperCase())).toEqual(await show(itemId));
    expect((await show(itemId)).id).toBe(itemId);
  });

  it('ships only while it is live and its owner is on level 2', async () => {
    const { owner, sellerId, handle } = await addSeller();
    const add = (visibility: Visibility, ships: boolean) =>
      api.addItem(sellerId, { visibility, ships });
    const live = await add('live', true);
    const others = [
      await add('live', false),
      await add('next_show', true),
      await add('teaser', true),
    ];
    for (const [level, shipping] of [
      [2, [live]],
      [1, []],
      [0, []],
      [3, [live]],
    ] as const) {
      await api.db.update(users).set({ verificationLevel: level }).where(eq(users.id, owner.id));
      const { listings, total } = await search({ seller: handle, ships: 'true' });
      expect(listings.map((one) => one.id)).toEqual(shipping);
      expect(total.count).toBe(shipping.length);
      const all = await search({ seller: handle });
      expect(all.listings).toHaveLength(4);
      expect(all.listings.filter((one) => one.ships).map((one) => one.id)).toEqual(shipping);
      expect((await show(live)).ships).toBe(shipping.length === 1);
    }
    for (const itemId of others) expect((await show(itemId)).ships).toBe(false);
  });

  it('says what it costs and whether someone holds it', async () => {
    const { sellerId, handle } = await addSeller();
    const add = (values: Partial<typeof items.$inferInsert>) =>
      api.addItem(sellerId, { visibility: 'live', ...values });
    const free = await add({ priceCents: 0 });
    const ask = await add({});
    const held = await add({ priceCents: 5_000, visibility: 'next_show' });
    await api.holdItem(held);
    const { listings } = await search({ seller: handle, sort: 'price_low' });
    expect(
      listings.map(({ id, price, isOnHold }) => [id, price.state, price.cents, isOnHold]),
    ).toEqual([
      [free, 'amount', 0, false],
      [held, 'amount', 5_000, true],
      [ask, 'ask', null, false],
    ]);
  });

  /** Files as the worker leaves them. */
  async function addPhoto(itemId: string, values: Parameters<TestApi['addPhoto']>[1]) {
    const photoId = await api.addPhoto(itemId, { originalType: 'image/jpeg', ...values });
    const keys = photoKeys(photoId, values?.rendering ?? 1);
    const file = { body: Buffer.from(''), contentType: 'image/webp', createdAt: new Date() };
    for (const key of [keys.large, keys.thumbnail, keys.original]) api.storage.files.set(key, file);
    return photoId;
  }

  it('has links to its finished photos, and never asks for one to an original', async () => {
    const { sellerId, handle } = await addSeller();
    const itemId = await api.addItem(sellerId, { ...SLAB, visibility: 'live' });
    const without = await api.addItem(sellerId, { visibility: 'live' });
    await addPhoto(itemId, { kind: 'other' });
    await addPhoto(itemId, { kind: 'back' });
    const front = await addPhoto(itemId, { kind: 'front', status: 'processing', rendering: 3 });
    await addPhoto(itemId, { kind: 'other', status: 'waiting', rendering: 0 });
    await addPhoto(itemId, { kind: 'other', status: 'rejected', rendering: 0 });
    const asked = vi.spyOn(globalThis, 'fetch');

    const { listings } = await search({ seller: handle });
    const photo = listings.find((one) => one.id === itemId)?.photo;
    expect(photo?.thumbnail).toContain(`${front}/3-thumbnail`);
    expect(Object.keys(photo ?? {}).sort()).toEqual(['cut', 'large', 'thumbnail']);
    expect(listings.find((one) => one.id === without)?.photo).toBeNull();
    expect(asked).toHaveBeenCalledTimes(1);

    const page = await show(itemId);
    expect(page.photos.map(({ kind }) => kind)).toEqual(['front', 'back', 'other']);
    expect(page.photo?.large).toContain(`${front}/3-large`);
    expect(asked).toHaveBeenCalledTimes(2);
    for (const [, options] of asked.mock.calls) {
      const body = JSON.parse(options?.body as string) as { expiresIn: number; paths: string[] };
      expect(body.expiresIn).toBe(businessConfig.photos.viewLinkMinutes * 60);
      expect(body.paths.filter((path) => path.includes('original'))).toEqual([]);
    }
  });

  it('does not show another side as its front', async () => {
    const { sellerId, handle } = await addSeller();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    await addPhoto(itemId, { kind: 'back' });
    expect((await search({ seller: handle })).listings).toMatchObject([
      { id: itemId, photo: null },
    ]);
    expect(await show(itemId)).toMatchObject({ photo: null, photos: [{ kind: 'back' }] });
  });

  it('still shows without photos when the storage is down', async () => {
    const { sellerId, handle } = await addSeller();
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    await addPhoto(itemId, { kind: 'front' });
    api.storage.mode = 'down';
    expect((await search({ seller: handle })).listings).toMatchObject([
      { id: itemId, photo: null },
    ]);
    expect(await show(itemId)).toMatchObject({ id: itemId, photo: null, photos: [] });
    expect(api.reportError).toHaveBeenCalledOnce(); // an outage is one problem
  });
});
