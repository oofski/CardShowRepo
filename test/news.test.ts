import { bids, follows, items, offers, reservations, sales, sellerAccounts } from '@app/db';
import { SALE_CHANGES, SALE_NEWS } from '@app/domain';
import type { FakeCard, SignedEvent } from '@app/providers/testing';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import { DAY, type Person, startTestApi, type TestApi } from '../apps/api/test/test-api.ts';
import { giveCard } from '../apps/api/test/purchase-scene.ts';
import { type QuickWorker, startQuickWorker } from './quick-worker.ts';

// After each step of a deal exactly the right people have the right news, and nobody else has any. Everything
// goes through the real API and the real jobs, as in the test of milestone 5.

let api: TestApi;
let worker: QuickWorker;
/** Everything that Stripe has ever sent. */
const history: SignedEvent[] = [];
beforeAll(async () => {
  api = await startTestApi(inject('databaseServerUrl'));
  worker = await startQuickWorker(api);
});
afterAll(async () => {
  await worker.stop();
  await api.close();
});

/** What people are called in what a test expects. */
const names = new Map<string, string>();
const called = <P extends { id: string }>(person: P, as: string): P => {
  names.set(person.id, as);
  return person;
};

const readNews = () =>
  api.database.query(
    'select id, user_id, kind, count, seller_id, group_id, ref_id from app.notifications order by id',
  );
const seen = new Map<string, number>();
/** Who has been told what since the last time, in the order of the letters: "buyer sale_paid". */
async function told(): Promise<string[]> {
  const news: string[] = [];
  for (const { id, user_id: userId, kind, count } of await readNews()) {
    const isNew = Number(count) - (seen.get(String(id)) ?? 0);
    seen.set(String(id), Number(count));
    const who = names.get(String(userId)) ?? 'somebody else';
    for (let one = 0; one < isNew; one += 1) news.push(`${who} ${String(kind)}`);
  }
  return news.toSorted();
}
const everyone = (kind: string) => [`buyer ${kind}`, `owner ${kind}`, `staff ${kind}`];
const shop = (kind: string) => [`owner ${kind}`, `staff ${kind}`];

type Body = Record<string, unknown>;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
async function send<T>(who: Person, method: Method, path: string, body?: Body) {
  const response = await api.call(who, method, `/v1${path}`, body);
  if (response.statusCode >= 300) throw new Error(`${method} ${path}: ${response.body}`);
  return (response.body === '' ? undefined : response.json()) as T;
}
const post = <T = { id: string }>(who: Person, path: string, body: Body = {}) =>
  send<T>(who, 'POST', path, body);

async function deliver({ body, signature }: SignedEvent): Promise<void> {
  const response = await api.app.inject({
    method: 'POST',
    url: '/v1/webhooks/stripe',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    payload: body,
  });
  expect(response.statusCode).toBe(200);
}
/** Until Stripe has nothing more to say, and the worker nothing more to do. */
async function settle(): Promise<void> {
  for (;;) {
    await worker.runAll();
    const events = api.payments.takeEvents();
    if (events.length === 0) return;
    history.push(...events);
    for (const event of events) await deliver(event);
  }
}
/** The time that a sale waits for is over. */
async function passTime(saleId: string): Promise<void> {
  await api.db.update(sales).set({ dueAt: new Date() }).where(eq(sales.id, saleId));
  await worker.run('sales.advance', {});
  await settle();
}

/** A shop with two people at a show that is on, someone who buys, and someone who would like to. */
async function createScene({ card = 'works' as FakeCard } = {}) {
  const [owner, staff, buyer, other] = [
    called(await api.addPerson(), 'owner'),
    called(await api.addPerson(), 'staff'),
    called(await api.addPerson(), 'buyer'),
    called(await api.addPerson(), 'other'),
  ];
  await post(owner, '/seller');
  await post(owner, '/seller/onboarding');
  const [seller] = await api.db
    .select()
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, owner.id));
  if (seller === undefined) throw new Error('No seller');
  api.payments.changeSeller(seller.providerAccountId ?? '', { enabled: true, need: null });
  await settle();
  await api.addStaff(seller.id, staff);
  await api.addAddress(owner.id);
  const [startsAt, endsAt] = [new Date(Date.now() - DAY / 24), new Date(Date.now() + DAY / 24)];
  await api.addBooth(await api.addShow({ startsAt, endsAt }), seller.id);
  const values = { visibility: 'live', priceCents: 60_000, ships: true } as const;
  const itemId = await api.addItem(seller.id, values);
  const cardId = await giveCard(api, buyer, card);
  await told();
  return { owner, staff, buyer, other, sellerId: seller.id, itemId, cardId };
}
type Scene = Awaited<ReturnType<typeof createScene>>;

const offerAtBooth = (who: Person, { itemId }: Pick<Scene, 'itemId'>) =>
  post(who, `/items/${itemId}/offers`, { channel: 'booth', amountCents: 1_000 });
const counter = (who: Person, { id }: { id: string }, amountCents = 2_000) =>
  post(who, `/offers/${id}/counter`, { amountCents });

interface NewsPage {
  notifications: {
    id: string;
    kind: string;
    count: number;
    as: string | null;
    sellerId: string | null;
    happenedAt: string;
    opens: { what: string; id: string };
  }[];
}
/** What someone reads: how often it has happened, for which side, and what it opens. */
async function newsFor(who: Person) {
  const { notifications } = await send<NewsPage>(who, 'GET', '/notifications?unread=true');
  const { unread } = await send<{ unread: number }>(who, 'GET', '/notifications/count');
  expect(unread).toBe(notifications.length);
  return notifications.map(({ kind, count, as, sellerId, opens }) => ({
    kind,
    count,
    as,
    sellerId,
    opens: opens.id,
  }));
}

/** An offer that the staff accept. The card of the buyer is charged by a job. */
async function buy(scene: Scene) {
  const { buyer, staff, itemId, cardId } = scene;
  await told();
  const offer = await post(buyer, `/items/${itemId}/offers`, {
    channel: 'online',
    amountCents: 50_000,
    paymentMethodId: cardId,
  });
  expect(await told()).toEqual(shop('offer_received'));
  const { sale } = await post<{ sale: { id: string } }>(staff, `/offers/${offer.id}/accept`);
  expect(await told()).toEqual(['buyer offer_accepted']);
  await settle();
  return sale.id;
}
const ship = (who: Person, saleId: string) =>
  post(who, `/sales/${saleId}/shipment`, {
    carrier: 'ups',
    trackingNumber: '1Z5R89390357567127',
  });

describe('a deal that is paid online', () => {
  it('from the offer to the end', async () => {
    const scene = await createScene();
    const { owner, staff, buyer } = scene;
    const saleId = await buy(scene);
    expect(await told()).toEqual(everyone('sale_paid'));
    await ship(staff, saleId);
    expect(await told()).toEqual(['buyer sale_shipped']);
    await post(buyer, `/sales/${saleId}/received`);
    expect(await told()).toEqual(shop('sale_delivered'));
    await passTime(saleId);
    expect(await told()).toEqual(everyone('sale_completed')); // and nothing about the payout
    await post(buyer, `/sales/${saleId}/rating`, { stars: 5 });
    await post(owner, `/sales/${saleId}/rating`, { stars: 5 });
    expect(await told()).toEqual([]);
  });

  it('the seller cancels, and the money goes back', async () => {
    const scene = await createScene();
    const saleId = await buy(scene);
    await told();
    await post(scene.owner, `/sales/${saleId}/cancel`);
    expect(await told()).toEqual(['buyer sale_cancelled']);
    await settle();
    expect(await told()).toEqual(['buyer sale_refunded']);
  });

  it('nobody sends it, and nobody says that it is there', async () => {
    const [late, silent] = [await createScene(), await createScene()];
    const [lateId, silentId] = [await buy(late), await buy(silent)];
    await told();
    await passTime(lateId);
    expect(await told()).toEqual([...everyone('sale_cancelled'), 'buyer sale_refunded'].toSorted());
    await ship(silent.owner, silentId);
    await told();
    await passTime(silentId);
    expect(await told()).toEqual(everyone('sale_delivered')); // the 48 hours of the buyer begin
  });

  it('the card of the buyer does not work: only they learn of it', async () => {
    const [gone, silent] = [
      await createScene({ card: 'declined' }),
      await createScene({ card: 'declined' }),
    ];
    const goneId = await buy(gone);
    expect(await told()).toEqual(['buyer payment_failed']);
    await post(gone.buyer, `/sales/${goneId}/cancel`);
    await settle();
    expect(await told()).toEqual(shop('sale_cancelled'));
    const silentId = await buy(silent);
    await told();
    await passTime(silentId);
    expect(await told()).toEqual(everyone('sale_cancelled'));
  });

  it('the card is sold at the table before it is sent', async () => {
    const scene = await createScene();
    const saleId = await buy(scene);
    await told();
    await post(scene.staff, `/items/${scene.itemId}/mark-sold`, {
      clientId: crypto.randomUUID(),
      priceCents: 100,
      showId: null,
      cancelsOnlineSale: true,
    });
    expect(await told()).toEqual(['buyer sale_cancelled']);
    await settle();
    expect(await told()).toEqual(['buyer sale_refunded']);
    expect(saleId).toBeDefined();
  });

  it('the bank of the buyer takes the money back', async () => {
    const scene = await createScene();
    const saleId = await buy(scene);
    await told();
    const payment = api.payments.payments().find((one) => one.saleId === saleId);
    const caseRef = api.payments.openChargeback(payment?.ref ?? '');
    await settle();
    expect(await told()).toEqual([]);
    api.payments.changeChargeback(caseRef, { status: 'lost' });
    await settle();
    expect(await told()).toEqual(everyone('sale_refunded'));
  });
});

/** The buyer has the card, and says that it is a fake. */
async function disputeFake() {
  const scene = await createScene();
  const { owner, buyer } = scene;
  const saleId = await buy(scene);
  await ship(owner, saleId);
  await post(buyer, `/sales/${saleId}/received`);
  const background = '#204060';
  const picture = sharp({ create: { width: 600, height: 800, channels: 3, background } });
  const file = new Uint8Array(await picture.jpeg().toBuffer());
  const { photo, upload } = await post<{
    photo: { id: string };
    upload: { method: string; url: string; headers: Record<string, string> };
  }>(buyer, `/sales/${saleId}/evidence`, { contentType: 'image/jpeg', bytes: file.byteLength });
  const { method, headers } = upload;
  expect((await fetch(upload.url, { method, headers, body: file })).status).toBe(200);
  await post(buyer, `/sales/${saleId}/evidence/${photo.id}/uploaded`);
  await told();
  const { dispute } = await post<{ dispute: { id: string } }>(buyer, `/sales/${saleId}/dispute`, {
    reason: 'fake',
    note: 'The label is wrong',
  });
  expect(await told()).toEqual(shop('dispute'));
  return { ...scene, saleId, disputeId: dispute.id };
}

describe('a dispute', () => {
  it('that ends with a return', async () => {
    const { owner, staff, buyer, saleId, disputeId } = await disputeFake();
    await post(staff, `/disputes/${disputeId}/answer`, { answer: 'return' });
    expect(await told()).toEqual(['buyer dispute']);
    await ship(buyer, saleId);
    expect(await told()).toEqual(shop('dispute'));
    await post(owner, `/sales/${saleId}/received`);
    expect(await told()).toEqual(['buyer dispute']);
    await settle();
    expect(await told()).toEqual(['buyer sale_refunded']);
  });

  it('that an admin decides, who is on no side', async () => {
    const { owner, saleId, disputeId } = await disputeFake();
    const admin = called(await api.addPerson({}, { isAdmin: true }), 'admin');
    await post(owner, `/disputes/${disputeId}/answer`, { answer: 'contest', note: 'It is real' });
    expect(await told()).toEqual(['buyer dispute']);
    await passTime(saleId); // it only waits for longer
    expect(await told()).toEqual([]);
    const decision = { decision: 'complete', note: 'Looked at it' };
    await post(admin, `/admin/disputes/${disputeId}/decision`, decision);
    expect(await told()).toEqual(everyone('dispute'));
  });

  it('that nobody answers in time, and one that the buyer takes back', async () => {
    const [silent, settled] = [await disputeFake(), await disputeFake()];
    await passTime(silent.saleId);
    expect(await told()).toEqual(everyone('dispute'));
    // An admin has not decided yet, so the seller can still say something.
    const late = { answer: 'contest', note: 'It is real' };
    await post(silent.owner, `/disputes/${silent.disputeId}/answer`, late);
    expect(await told()).toEqual(['buyer dispute']);
    await post(silent.owner, `/disputes/${silent.disputeId}/answer`, late);
    expect(await told()).toEqual([]);
    await post(settled.buyer, `/disputes/${settled.disputeId}/withdraw`);
    expect(await told()).toEqual(shop('dispute'));
  });

  it('that we open ourselves, without a word about why', async () => {
    const scene = await createScene();
    const saleId = await buy(scene);
    await ship(scene.owner, saleId);
    await post(scene.buyer, `/sales/${saleId}/received`);
    await told();
    const removed = { removedAt: new Date(), visibility: 'private' } as const;
    await api.db.update(items).set(removed).where(eq(items.id, scene.itemId));
    await passTime(saleId);
    expect(await told()).toEqual(everyone('dispute'));
  });
});

const minuteAgo = () => new Date(Date.now() - 60_000);
const expireDeals = () => worker.run('deals.expire', {});

describe('a deal at a booth', () => {
  it('with counteroffers, a hold and other people who wanted it', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, other, itemId } = scene;
    const first = await offerAtBooth(buyer, scene);
    expect(await told()).toEqual(shop('offer_received'));
    await offerAtBooth(other, scene);
    expect(await told()).toEqual(shop('offer_received'));
    const theirs = await post(staff, `/offers/${first.id}/counter`, { amountCents: 2_000 });
    expect(await told()).toEqual(['buyer offer_countered']); // and not the owner
    const mine = await post(buyer, `/offers/${theirs.id}/counter`, { amountCents: 1_500 });
    expect(await told()).toEqual(shop('offer_countered'));
    const last = await post(owner, `/offers/${mine.id}/counter`, { amountCents: 1_800 });
    await told();
    const { hold } = await post<{ hold: { id: string } }>(buyer, `/offers/${last.id}/accept`);
    expect(await told()).toEqual([
      'other offer_ended',
      'owner offer_accepted',
      'staff offer_accepted',
    ]);

    await post(buyer, `/reservations/${hold.id}/cancel`);
    expect(await told()).toEqual(shop('hold_ended'));
    const again = await offerAtBooth(other, scene);
    const held = await post<{ hold: { id: string } }>(owner, `/offers/${again.id}/accept`);
    expect(await told()).toEqual([...shop('offer_received'), 'other offer_accepted'].toSorted());
    await post(owner, `/reservations/${held.hold.id}/cancel`);
    expect(await told()).toEqual(['other hold_ended']);

    const third = await offerAtBooth(buyer, scene);
    await post(owner, `/offers/${third.id}/accept`);
    await told();
    const sale = { clientId: crypto.randomUUID(), priceCents: 1_000, showId: null };
    await post(owner, `/items/${itemId}/mark-sold`, sale);
    expect(await told()).toEqual(['buyer hold_ended']); // it was sold to someone else
    await post(owner, `/items/${itemId}/mark-sold`, sale);
    expect(await told()).toEqual([]);
  });

  it('that ends well: whoever has bought it needs no news', async () => {
    const scene = await createScene();
    const offer = await offerAtBooth(scene.buyer, scene);
    await post(scene.owner, `/offers/${offer.id}/accept`);
    await told();
    const sale = { clientId: crypto.randomUUID(), priceCents: 1_000, showId: null };
    await post(scene.owner, `/items/${scene.itemId}/mark-sold`, { ...sale, offerId: offer.id });
    expect(await told()).toEqual([]);
  });

  it('that is over, when the same buyer pays at the table after all', async () => {
    const scene = await createScene();
    const { owner, buyer, other, itemId } = scene;
    const offer = await offerAtBooth(buyer, scene);
    const { hold } = await post<{ hold: { id: string } }>(owner, `/offers/${offer.id}/accept`);
    await post(buyer, `/reservations/${hold.id}/cancel`);
    await offerAtBooth(buyer, scene);
    await offerAtBooth(other, scene);
    await told();
    const sale = { clientId: crypto.randomUUID(), priceCents: 1_000, showId: null };
    await post(owner, `/items/${itemId}/mark-sold`, { ...sale, offerId: offer.id });
    expect(await told()).toEqual(['other offer_ended']); // the buyer has the card, and has lost nothing
  });

  it('that is declined, taken back or forgotten', async () => {
    const scene = await createScene();
    const { owner, buyer, other, itemId } = scene;
    const declined = await offerAtBooth(buyer, scene);
    const withdrawn = await offerAtBooth(other, scene);
    await told();
    await post(owner, `/offers/${declined.id}/decline`);
    expect(await told()).toEqual(['buyer offer_declined']);
    await post(other, `/offers/${withdrawn.id}/withdraw`);
    expect(await told()).toEqual([]);

    const forgotten = await offerAtBooth(buyer, scene);
    await told();
    const isThis = eq(offers.id, forgotten.id);
    await api.db.update(offers).set({ expiresAt: minuteAgo() }).where(isThis);
    await expireDeals();
    expect(await told()).toEqual(['buyer offer_ended']);

    const answered = await counter(owner, await offerAtBooth(buyer, scene));
    await told();
    const isAnswer = eq(offers.id, answered.id);
    await api.db.update(offers).set({ expiresAt: minuteAgo() }).where(isAnswer);
    await expireDeals();
    expect(await told()).toEqual(['buyer offer_ended']); // and not whoever has made it

    const accepted = await offerAtBooth(buyer, scene);
    await post(owner, `/offers/${accepted.id}/accept`);
    await told();
    const isHold = eq(reservations.itemId, itemId);
    await api.db.update(reservations).set({ expiresAt: minuteAgo() }).where(isHold);
    await expireDeals();
    expect(await told()).toEqual(everyone('hold_ended'));
    await expireDeals();
    expect(await told()).toEqual([]);
  });

  it('that a block ends looks like one that was declined', async () => {
    const [blocked, declined] = [await createScene(), await createScene()];
    const offer = async (scene: Scene) => {
      const { id } = await offerAtBooth(scene.buyer, scene);
      return send<{ id: string; threadId: string }>(scene.buyer, 'GET', `/offers/${id}`);
    };
    const [first, second] = [await offer(blocked), await offer(declined)];
    await told();
    await post(blocked.staff, '/blocks', { threadId: first.threadId });
    await post(declined.staff, `/offers/${second.id}/decline`);
    expect(await told()).toEqual(['buyer offer_declined', 'buyer offer_declined']);

    const read = async ({ buyer }: Scene) => {
      const { notifications } = await send<NewsPage>(buyer, 'GET', '/notifications');
      return notifications.map(({ id: _id, happenedAt: _at, opens, ...rest }) => [
        rest,
        opens.what,
        typeof opens.id,
      ]);
    };
    expect(await read(blocked)).toEqual(await read(declined));
  });
});

describe('someone who changes sides', () => {
  it('has left the seller: an answer to their own offer is news for them', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, other, sellerId } = scene;
    const mine = await counter(
      buyer,
      await counter(owner, await offerAtBooth(buyer, scene)),
      1_500,
    );
    const ofShop = { kind: 'offer_countered', count: 1, as: 'seller', sellerId, opens: mine.id };
    expect(await newsFor(staff)).toContainEqual(ofShop);
    await send(owner, 'DELETE', `/seller/members/${staff.id}`);
    expect(await newsFor(staff)).toEqual([]);

    await post(buyer, `/offers/${mine.id}/withdraw`);
    for (const who of [staff, other]) {
      const answer = await counter(owner, await offerAtBooth(who, scene));
      const own = { kind: 'offer_countered', count: 1, as: 'buyer', sellerId: null };
      expect(await newsFor(who)).toEqual([{ ...own, opens: answer.id }]);
    }
  });

  it('works for the seller now: the offers of others are news for the seller, and stay there', async () => {
    const scene = await createScene();
    const { owner, buyer, other, sellerId } = scene;
    const answer = await counter(owner, await offerAtBooth(other, scene));
    await post(other, `/offers/${answer.id}/decline`);
    await api.addStaff(sellerId, other);
    const theirs = await counter(
      buyer,
      await counter(owner, await offerAtBooth(buyer, scene)),
      1_500,
    );
    const ofShop = { kind: 'offer_countered', count: 1, as: 'seller', sellerId, opens: theirs.id };
    expect(await newsFor(other)).toContainEqual(ofShop);
    await send(owner, 'DELETE', `/seller/members/${other.id}`);
    expect(await newsFor(other)).toEqual([]);
  });

  it('stays the buyer of what they have bought before', async () => {
    const scene = await createScene();
    const { owner, staff, buyer, sellerId, itemId } = scene;
    const about = { itemId, body: 'Is it still there?' };
    const { thread } = await post<{ thread: { id: string } }>(buyer, '/threads', about);
    const saleId = await buy(scene);
    await api.addStaff(sellerId, buyer);
    await told();
    await ship(owner, saleId);
    expect(await told()).toEqual(['buyer sale_shipped']);
    await passTime(saleId);
    expect(await told()).toEqual(everyone('sale_delivered'));
    await post(staff, `/threads/${thread.id}/messages`, { body: 'It is on its way' });
    expect(await told()).toEqual(['buyer message_received']);
    await post(buyer, `/threads/${thread.id}/messages`, { body: 'Thanks' });
    expect(await told()).toEqual(shop('message_received')); // for the others the buyer has written
    const own = { count: 1, as: 'buyer', sellerId: null };
    expect(await newsFor(buyer)).toMatchObject([
      { ...own, kind: 'message_received', opens: thread.id },
      { ...own, kind: 'sale_delivered', opens: saleId },
      { ...own, kind: 'sale_shipped', opens: saleId },
      { ...own, kind: 'sale_paid', opens: saleId },
      { ...own, kind: 'offer_accepted' },
    ]);
  });
});

it('bids and what an admin does are news too, and what they open is there', async () => {
  const { owner, staff, buyer, sellerId, itemId, cardId: paymentMethodId } = await createScene();
  const slab = { grader: 'PSA', grade: '10' } as const;
  const bidFor = async (certNumber: string) => {
    const cardId = await api.addCard();
    const copy = { ...slab, certNumber, cardId, visibility: 'live', ships: true } as const;
    const terms = { slab, amountCents: 10_000, isAnonymous: true, paymentMethodId };
    return {
      copyId: await api.addItem(sellerId, copy),
      bidId: (await post(buyer, '/bids', { cardId, ...terms })).id,
    };
  };
  const [accepted, forgotten] = [await bidFor('84512277'), await bidFor('84512278')];
  // As if it were the next full hour, when everyone sees them.
  await api.database.query(`update app.bids set created_at = created_at - interval '1 hour'`);
  await worker.run('bids.tell', {});
  expect(await told()).toEqual([...shop('bid_received'), ...shop('bid_received')].toSorted());
  const ofShop = { kind: 'bid_received', count: 2, as: 'seller', sellerId, opens: null };
  const sellerBids = `/seller/bids?sellerId=${sellerId}`;
  for (const who of [owner, staff]) {
    expect(await newsFor(who)).toEqual([ofShop]);
    expect((await send<{ total: number }>(who, 'GET', sellerBids)).total).toBe(2);
  }
  await send(owner, 'DELETE', `/seller/members/${staff.id}`);
  expect(await newsFor(staff)).toEqual([]);

  const offer = await post(owner, `/bids/${accepted.bidId}/accept`, { itemId: accepted.copyId });
  expect(await told()).toEqual(['buyer bid_accepted']);
  const isForgotten = eq(bids.id, forgotten.bidId);
  await api.db.update(bids).set({ expiresAt: minuteAgo() }).where(isForgotten);
  await expireDeals();
  expect(await told()).toEqual(['buyer bid_ended']);
  const own = { count: 1, as: 'buyer', sellerId: null };
  expect(await newsFor(buyer)).toEqual([
    { ...own, kind: 'bid_ended', opens: forgotten.bidId },
    { ...own, kind: 'bid_accepted', opens: offer.id },
  ]);
  expect((await send<{ id: string }>(buyer, 'GET', `/offers/${offer.id}`)).id).toBe(offer.id);
  const closed = await send<{ bids: { id: string }[] }>(buyer, 'GET', '/bids?tab=closed');
  expect(closed.bids.map(({ id }) => id)).toContain(forgotten.bidId);

  const admin = called(await api.addPerson({}, { isAdmin: true }), 'admin');
  await post(admin, `/admin/items/${itemId}/removal`, { reason: 'fake', note: 'Look at it' });
  expect(await told()).toEqual(['owner notice']);
  const { notices } = await send<{ notices: { id: string }[] }>(owner, 'GET', '/me/notices');
  const [first] = await newsFor(owner);
  expect(first).toEqual({
    kind: 'notice',
    count: 1,
    as: null,
    sellerId: null,
    opens: notices[0]?.id,
  });
});

it('a message is news for the other side', async () => {
  const { owner, staff, buyer, itemId } = await createScene();
  const { thread } = await post<{ thread: { id: string } }>(buyer, '/threads', {
    itemId,
    body: 'Is it still there?',
  });
  expect(await told()).toEqual(shop('message_received'));
  const answer = { body: 'Yes', clientId: crypto.randomUUID() };
  await post(staff, `/threads/${thread.id}/messages`, answer);
  expect(await told()).toEqual(['buyer message_received']); // and not the owner
  await post(staff, `/threads/${thread.id}/messages`, answer);
  expect(await told()).toEqual([]);
  await post(owner, `/threads/${thread.id}/messages`, { body: 'Come and see' });
  expect(await told()).toEqual(['buyer message_received']);
});

it('what a show says about a table is news for the seller, and a move for the followers', async () => {
  const { owner, staff, other } = await createScene();
  const organizer = called(await api.addPerson(), 'organizer');
  const showId = await api.addShow({ organizerUserId: organizer.id });
  const invitation = { sellerHandle: owner.handle };
  const booth = await post(organizer, `/shows/${showId}/invitations`, invitation);
  expect(await told()).toEqual(shop('booth_changed'));
  await post(staff, `/booths/${booth.id}/accept`, { dates: await api.datesOf(showId) });
  expect(await told()).toEqual([]);
  const table = { tableNumber: '214' };
  await send(organizer, 'PATCH', `/shows/${showId}/booths/${booth.id}`, table);
  await send(organizer, 'PATCH', `/shows/${showId}/booths/${booth.id}`, table);
  expect(await told()).toEqual(shop('booth_changed'));

  await api.db.insert(follows).values([
    { userId: other.id, showId },
    { userId: organizer.id, showId },
  ]);
  const refused = called(await api.addPerson(), 'refused');
  await api.addBooth(showId, await api.addSeller(refused), { status: 'refused' });
  await send(organizer, 'PATCH', `/shows/${showId}`, { version: 1, name: 'A new name' });
  expect(await told()).toEqual([]);
  const days = [{ date: '2099-01-10', opens: '09:00', closes: '17:00' }];
  await send(organizer, 'PATCH', `/shows/${showId}`, { version: 2, days });
  const moved = ['other show_changed', ...shop('booth_changed')];
  expect(await told()).toEqual(moved);
  await send(organizer, 'PATCH', `/shows/${showId}`, { version: 3, isCancelled: true });
  expect(await told()).toEqual(moved);
});

it('an invitation to a team is news for whoever has this address, and the seller learns nothing', async () => {
  const { owner, sellerId, other } = await createScene();
  await api.db
    .update(sellerAccounts)
    .set({ plan: 'team', grantedPlan: 'team' })
    .where(eq(sellerAccounts.id, sellerId));
  const known = await post<Body>(owner, '/seller/invites', { email: other.email?.toUpperCase() });
  expect(await told()).toEqual(['other staff_invited']);
  const unknown = await post<Body>(owner, '/seller/invites', { email: 'nobody@example.com' });
  expect(await told()).toEqual([]);
  expect(Object.keys(known)).toEqual(Object.keys(unknown));
});

it('everything that comes again changes no news', async () => {
  await settle();
  const before = await readNews();
  const kinds = new Set(before.map(({ kind }) => kind));
  const ofSales = SALE_CHANGES.flatMap((change) => SALE_NEWS[change]?.kind ?? []);
  expect(ofSales.filter((kind) => !kinds.has(kind))).toEqual([]);

  expect(history.length).toBeGreaterThan(30);
  for (const event of history.toReversed()) await deliver(event);
  for (const event of history) await Promise.all([deliver(event), deliver(event)]);
  for (const queue of ['deals.expire', 'sales.advance', 'payments.check'] as const) {
    await Promise.all([worker.run(queue, {}), worker.run(queue, {})]);
  }
  await settle();
  expect(await readNews()).toEqual(before);
  expect(api.reportError).not.toHaveBeenCalled();
});
