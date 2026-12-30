import { randomUUID } from 'node:crypto';

import { follows, notifications, pushDevices, wantItems } from '@app/db';

import { accounts, type Caller, type Route, type Scene } from '../permission-table.ts';

// Everyone has these for themselves. Someone else's looks like one that does not exist, also for an admin.
const theirs = (status: number) => ({ ...accounts('404 not_found'), buyer: status });

const CARD = {
  sport: 'baseball',
  brand: 'Topps',
  year: '2011',
  setName: 'Update',
  cardNumber: 'US175',
  player: 'Mike Trout',
} as const;
const addWant = async ({ api, bystander }: Scene) => {
  const wantId = randomUUID();
  const card = { ...CARD, insertName: '', variation: '', parallel: '' };
  const want = { userId: bystander.id, productKey: 'a card', card, copy: 'any' } as const;
  await api.db.insert(wantItems).values({ id: wantId, ...want });
  return { wantId };
};
const addFollow = async ({ api, bystander, showId }: Scene) => {
  const followId = randomUUID();
  await api.db.insert(follows).values({ id: followId, userId: bystander.id, showId });
  return { followId };
};
const PHONE = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/1',
  p256dh: `B${'A'.repeat(86)}`,
  auth: 'A'.repeat(22),
};
const addDevice = async ({ api, bystander }: Scene) => {
  const deviceId = randomUUID();
  const phone = { ...PHONE, endpoint: `${PHONE.endpoint}/${deviceId}` };
  await api.db.insert(pushDevices).values({ id: deviceId, userId: bystander.id, ...phone });
  return { deviceId };
};
/** One for the caller, and one for the staff of the seller in the scene. */
const addNews = async ({ api, sellerId, staff }: Scene, caller: Caller) => {
  const about = { groupId: randomUUID(), refId: randomUUID() };
  const news = { ...about, userId: staff.id, sellerId, kind: 'offer_received' } as const;
  await api.db.insert(notifications).values(news);
  if (caller !== undefined && 'handle' in caller) {
    const own = { ...about, userId: caller.id, kind: 'offer_ended' } as const;
    await api.db.insert(notifications).values(own);
  }
  return {};
};

export const rows: Record<string, Route> = {
  'GET /v1/notifications': { params: addNews, expected: accounts(200) },
  'GET /v1/notifications/count': { params: addNews, expected: accounts(200) },
  'POST /v1/notifications/read': {
    params: addNews,
    body: { all: true },
    expected: accounts(204),
  },

  'POST /v1/me/devices': { body: PHONE, expected: accounts(201) },
  'DELETE /v1/me/devices/{deviceId}': { params: addDevice, expected: theirs(204) },

  'GET /v1/wants': { expected: accounts(200) },
  'POST /v1/wants': { body: { card: CARD, maxPriceCents: 5_000 }, expected: accounts(201) },
  'PATCH /v1/wants/{wantId}': {
    params: addWant,
    body: { maxPriceCents: null },
    expected: theirs(200),
  },
  'DELETE /v1/wants/{wantId}': { params: addWant, expected: theirs(204) },
  'GET /v1/wants/matches': { expected: accounts(200) },

  'GET /v1/follows': { query: '?what=items', expected: accounts(200) },
  'GET /v1/follows/ids': { expected: accounts(200) },
  'GET /v1/me/waiting': { params: addNews, expected: accounts(200) },
  'GET /v1/shows/{showId}/mine': {
    params: async ({ showId }) => ({ showId }),
    expected: accounts(200),
  },
  'POST /v1/follows': {
    body: async ({ api, sellerId }) => ({
      itemId: await api.addItem(sellerId, { visibility: 'live' }),
    }),
    expected: {
      ...accounts(201),
      owner: '409 own_item',
      staff: '409 own_item',
      ownerAndStaff: '409 own_item',
    },
  },
  'DELETE /v1/follows/{followId}': { params: addFollow, expected: theirs(204) },
};
