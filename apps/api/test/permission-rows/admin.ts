import { randomUUID } from 'node:crypto';

import { items, messages, notices, ratings, reports, threads } from '@app/db';
import { eq } from 'drizzle-orm';

import { admins, type Caller, evenSuspended, type Route, type Scene } from '../permission-table.ts';

const WORDS = { reason: 'fake', note: 'The label is not real' } as const;

const addItem = async ({ api, sellerId }: Scene) => ({
  itemId: await api.addItem(sellerId, { visibility: 'live' }),
});
/** Taken down by an admin who does not matter here. */
async function addRemoved(scene: Scene) {
  const { api, owner } = scene;
  const { itemId } = await addItem(scene);
  const maker = await api.addPerson();
  const about = { kind: 'item_removed', itemId, about: 'A card' } as const;
  await api.db.insert(notices).values({ ...about, ...WORDS, userId: owner.id, madeBy: maker.id });
  const removed = { removedAt: new Date(), visibility: 'private' } as const;
  await api.db.update(items).set(removed).where(eq(items.id, itemId));
  return { itemId };
}

/** What the bystander wrote to the seller, reported by someone who does not matter here. */
async function addReport({ api, itemId, sellerId, bystander }: Scene) {
  const [threadId, messageId, reportId] = [randomUUID(), randomUUID(), randomUUID()];
  const count = { messageCount: 1, lastMessageAt: new Date() };
  const both = { itemId, sellerId, buyerId: bystander.id, about: 'A card' };
  await api.db.insert(threads).values({ id: threadId, ...both, ...count });
  const written = { senderId: bystander.id, number: 1, body: 'An insult' };
  await api.db.insert(messages).values({ id: messageId, threadId, ...written });
  await api.db.insert(reports).values({
    id: reportId,
    reporterId: (await api.addPerson()).id,
    subject: 'message',
    subjectId: messageId,
    reportedUserId: bystander.id,
    reason: 'abuse',
  });
  return { reportId };
}

async function addNotice({ api, bystander }: Scene, caller: Caller) {
  const noticeId = randomUUID();
  const userId = caller !== undefined && 'handle' in caller ? caller.id : bystander.id;
  const madeBy = (await api.addPerson()).id;
  const notice = { id: noticeId, userId, madeBy, kind: 'warning', ...WORDS } as const;
  await api.db.insert(notices).values(notice);
  return { noticeId };
}
async function addAnswer(scene: Scene) {
  const { noticeId } = await addNotice(scene, undefined);
  const answer = { status: 'answered', answer: 'It is real', answeredAt: new Date() } as const;
  await scene.api.db.update(notices).set(answer).where(eq(notices.id, noticeId));
  return { noticeId };
}

async function addRating({ api, sellerId, owner, bystander }: Scene) {
  const itemId = await api.addItem(sellerId, { visibility: 'live' });
  const { saleId } = await api.addPublicSale(itemId, { buyerId: bystander.id });
  const ratingId = randomUUID();
  const sides = { side: 'buyer', raterId: bystander.id, rateeId: owner.id } as const;
  const rating = { id: ratingId, saleId, stars: 1, visibleAt: new Date(), ...sides };
  await api.db.insert(ratings).values(rating);
  return { ratingId };
}

const addCard = async ({ api }: Scene) => ({ cardId: await api.addCard() });

export const rows: Record<string, Route> = {
  'GET /v1/me/notices': { expected: evenSuspended(200) },
  'POST /v1/me/notices/{noticeId}/answer': {
    params: addNotice,
    body: { text: 'It is real' },
    expected: evenSuspended(200),
  },

  'GET /v1/admin/overview': { expected: admins(200) },
  'GET /v1/admin/reports': { expected: admins(200) },
  'GET /v1/admin/reports/{reportId}': { params: addReport, expected: admins(200) },
  'GET /v1/admin/reports/{reportId}/conversation': { params: addReport, expected: admins(200) },
  'POST /v1/admin/reports/{reportId}/decision': {
    params: addReport,
    body: async ({ api, bystander }) => {
      const isTheirs = eq(reports.reportedUserId, bystander.id);
      const [report] = await api.db.select({ id: reports.id }).from(reports).where(isTheirs);
      return { reportIds: [report?.id], decision: 'warn', ...WORDS };
    },
    expected: admins(200),
  },
  'GET /v1/admin/notices': { expected: admins(200) },
  'POST /v1/admin/notices/{noticeId}/decision': {
    params: addAnswer,
    body: { decision: 'keep', note: 'We have looked again' },
    expected: admins(200),
  },

  'GET /v1/admin/items/{itemId}': { params: addItem, expected: admins(200) },
  'POST /v1/admin/items/{itemId}/removal': {
    params: addItem,
    body: WORDS,
    expected: admins(201),
  },
  'DELETE /v1/admin/items/{itemId}/removal': {
    params: addRemoved,
    body: { note: 'It is real' },
    expected: admins(200),
  },
  'POST /v1/admin/ratings/{ratingId}/removal': {
    params: addRating,
    body: { reason: 'abuse', note: 'It has a phone number' },
    expected: admins(201),
  },

  'GET /v1/admin/sellers': { query: '?show=all', expected: admins(200) },
  'GET /v1/admin/cards': { query: '?state=typed', expected: admins(200) },
  'GET /v1/admin/cards/{cardId}': { params: addCard, expected: admins(200) },
  'PATCH /v1/admin/cards/{cardId}': {
    params: addCard,
    body: {
      sport: 'golf',
      brand: 'Upper Deck',
      year: '2001',
      setName: 'Golf',
      player: 'Tiger',
      oldNameExists: true,
    },
    expected: admins(200),
  },
  'POST /v1/admin/cards/{cardId}/join': {
    params: addCard,
    body: async ({ api }) => ({ intoCardId: await api.addCard(), oldNameExists: true }),
    expected: admins(200),
  },
};
