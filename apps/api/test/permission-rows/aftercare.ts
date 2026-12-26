import { randomUUID } from 'node:crypto';

import { disputeEvidence, disputes } from '@app/db';
import { uploadKey } from '@app/domain';

import {
  accounts,
  admins,
  everyone,
  type Expected,
  type Route,
  type Scene,
} from '../permission-table.ts';

type SaleValues = Parameters<Scene['api']['addOnlineSale']>[1];
/** A sale of the seller in the scene to the bystander. */
const saleWith =
  (values?: SaleValues) =>
  async ({ api, sellerId, bystander }: Scene) => {
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const { saleId } = await api.addOnlineSale(itemId, { ...values, buyerId: bystander.id });
    return { saleId };
  };
/** For the two sides of it. Nobody else must see that it exists, also no admin. */
const thisDeal = (seller: number | string, buyer: number | string): Expected => ({
  ...accounts('404 not_found'),
  buyer,
  staff: seller,
  owner: seller,
  ownerAndStaff: seller, // they are staff there
});
const bothSides = (status: number) => thisDeal(status, status);

const disputeWith =
  (values: Partial<typeof disputes.$inferInsert>) =>
  async (scene: Scene): Promise<{ disputeId: string }> => {
    const { saleId } = await saleWith({ state: 'disputed' })(scene);
    const disputeId = randomUUID();
    const report = { reason: 'fake', note: 'It is fake', status: 'seller' } as const;
    await scene.api.db.insert(disputes).values({ id: disputeId, saleId, ...report, ...values });
    return { disputeId };
  };
const waitsForAdmin = disputeWith({ status: 'admin' });

const addPhoto = async (scene: Scene) => {
  const { saleId } = await saleWith({ state: 'delivered' })(scene);
  const evidenceId = randomUUID();
  const mine = { saleId, userId: scene.bystander.id, side: 'buyer' } as const;
  await scene.api.db.insert(disputeEvidence).values({ id: evidenceId, ...mine });
  const file = { body: Buffer.from('x'), contentType: 'image/webp', createdAt: new Date() };
  scene.api.storage.files.set(uploadKey(evidenceId), file);
  return { saleId, evidenceId };
};

export const rows: Record<string, Route> = {
  'GET /v1/sales/{saleId}': { params: saleWith(), expected: bothSides(200) },
  'POST /v1/sales/{saleId}/shipment': {
    params: saleWith(),
    body: { carrier: 'ups', trackingNumber: '1Z5R89390357567127' },
    expected: thisDeal(201, '409 not_your_turn'),
  },
  'POST /v1/sales/{saleId}/received': {
    params: saleWith({ state: 'shipped' }),
    expected: thisDeal('409 not_shipped', 200),
  },
  'POST /v1/sales/{saleId}/evidence': {
    params: saleWith({ state: 'delivered' }),
    body: { contentType: 'image/webp', bytes: 1_000 },
    expected: bothSides(201),
  },
  'POST /v1/sales/{saleId}/evidence/{evidenceId}/uploaded': {
    params: addPhoto,
    expected: thisDeal('404 not_found', 200), // only whoever has added it
  },
  'POST /v1/sales/{saleId}/dispute': {
    params: async (scene) => {
      const { saleId, evidenceId } = await addPhoto(scene);
      await scene.api.db.update(disputeEvidence).set({ status: 'ready' });
      return { saleId, evidenceId };
    },
    body: { reason: 'fake', note: 'It is fake' },
    expected: thisDeal('409 not_your_turn', 201),
  },
  'POST /v1/disputes/{disputeId}/answer': {
    params: disputeWith({}),
    body: { answer: 'refund' },
    expected: thisDeal(200, '409 not_your_turn'),
  },
  'POST /v1/disputes/{disputeId}/withdraw': {
    params: disputeWith({}),
    expected: thisDeal('409 not_your_turn', 200),
  },
  'POST /v1/sales/{saleId}/rating': {
    params: saleWith({ state: 'completed' }),
    body: { stars: 5 },
    expected: bothSides(201),
  },
  'GET /v1/sellers/{handle}/ratings': {
    params: async (scene) => ({ handle: scene.owner.handle }),
    expected: everyone(200),
  },

  'GET /v1/admin/disputes': { expected: admins(200) },
  'GET /v1/admin/disputes/{disputeId}': { params: waitsForAdmin, expected: admins(200) },
  'POST /v1/admin/disputes/{disputeId}/decision': {
    params: waitsForAdmin,
    body: { decision: 'refund', note: 'The card is fake' },
    expected: admins(200),
  },
};
