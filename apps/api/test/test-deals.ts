import { randomUUID } from 'node:crypto';

import { disputeEvidence, disputes, items, moneyMoves, sales, shipments, users } from '@app/db';
import type { DealState } from '@app/domain';
import { eq } from 'drizzle-orm';

import type { Person, TestApi } from './test-api.ts';

export const MINUTE = 60_000;
export const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
export const NUMBER = '1Z5R89390357567127';

type Response = Awaited<ReturnType<TestApi['call']>>;
export const errorOf = (response: Response) =>
  response.json<{ error: { code: string; details?: { path: string; known?: string }[] } }>().error;
/** The status, and why it was refused. */
export const codeOf = (response: Response) =>
  response.statusCode < 400
    ? String(response.statusCode)
    : `${response.statusCode} ${errorOf(response).code}`;

export interface SaleBody {
  state: string;
  paymentState: string;
  dueAt: string | null;
  endedBecause: string | null;
  actions: string[];
  shipTo: Record<string, unknown> | null;
  returnTo: Record<string, unknown> | null;
  shipment: Record<string, unknown> | null;
  returnShipment: Record<string, unknown> | null;
  dispute: (Record<string, unknown> & { id: string }) | null;
  photos: {
    id: string;
    from: string;
    status: string;
    links: { large: string; thumbnail: string } | null;
  }[];
  isBankDisputeOpen: boolean;
  ratings: Record<string, unknown>;
}

export interface Deal {
  owner: Person;
  staff: Person;
  buyer: Person;
  sellerId: string;
  itemId: string;
  saleId: string;
}

/** What the tests of parcels, disputes and ratings do again and again. */
export function dealTools(api: TestApi) {
  const { db } = api;
  const setDue = (saleId: string, minutes: number) =>
    db
      .update(sales)
      .set({ dueAt: minutesFromNow(minutes) })
      .where(eq(sales.id, saleId));

  /** An online sale of a shop with staff, and its parcel when it was sent. */
  async function addDeal(
    state: DealState,
    {
      dueIn = 60,
      shippedAgo = 60,
      deliveredBy = 'receiver',
      ...values
    }: {
      dueIn?: number;
      shippedAgo?: number;
      deliveredBy?: 'receiver' | 'deadline';
    } & Partial<typeof sales.$inferInsert> = {},
  ): Promise<Deal> {
    const [owner, staff, buyer] = [
      await api.addPerson({}, { displayName: 'The Shop' }),
      await api.addPerson({}, { displayName: 'Secret Staff' }),
      await api.addPerson({}, { displayName: 'The Buyer' }),
    ];
    const sellerId = await api.addSeller(owner);
    await api.addStaff(sellerId, staff);
    const itemId = await api.addItem(sellerId, { visibility: 'live' });
    const { saleId } = await api.addOnlineSale(itemId, { state, buyerId: buyer.id, ...values });
    if (['sold', 'shipped', 'delivered', 'disputed'].includes(state)) await setDue(saleId, dueIn);
    if (['shipped', 'delivered', 'disputed', 'completed'].includes(state)) {
      const isThere = state === 'delivered' || state === 'completed';
      await db.insert(shipments).values({
        saleId,
        direction: 'to_buyer',
        carrier: 'ups',
        trackingNumber: NUMBER,
        signatureRequired: false,
        shippedAt: minutesFromNow(-shippedAgo),
        ...(isThere && { deliveredAt: new Date(), deliveredBy }),
      });
    }
    return { owner, staff, buyer, sellerId, itemId, saleId };
  }

  /** A sale with an open dispute about a fake, unless the values say otherwise. */
  async function addDisputed(
    values: Partial<typeof disputes.$inferInsert> = {},
    sale: Parameters<typeof addDeal>[1] = {},
  ): Promise<Deal & { disputeId: string }> {
    const deal = await addDeal('disputed', sale);
    if (values.reason !== 'not_received') {
      // Whoever says what is wrong with a card has it.
      await db
        .update(shipments)
        .set({ deliveredAt: new Date(), deliveredBy: sale.deliveredBy ?? 'receiver' })
        .where(eq(shipments.saleId, deal.saleId));
    }
    const disputeId = randomUUID();
    const isReturn = values.status === 'return' || values.status === 'returning';
    await db.insert(disputes).values({
      id: disputeId,
      saleId: deal.saleId,
      reason: 'fake',
      note: 'The label is wrong',
      status: 'seller',
      ...(isReturn && {
        returnToId: await api.addAddress(deal.owner.id, { replacedAt: new Date() }),
      }),
      ...values,
    });
    if (values.status === 'returning') {
      await db.insert(shipments).values({
        saleId: deal.saleId,
        direction: 'to_seller',
        carrier: 'fedex',
        trackingNumber: '986578788855',
        signatureRequired: false,
        shippedAt: new Date(),
      });
    }
    return { ...deal, disputeId };
  }

  const addPhotoOf = async (
    { saleId }: { saleId: string },
    who: Person,
    values: Partial<typeof disputeEvidence.$inferInsert> = {},
  ): Promise<string> => {
    const id = randomUUID();
    const mine = { saleId, userId: who.id, side: 'buyer', status: 'ready' } as const;
    await db.insert(disputeEvidence).values({ id, ...mine, ...values });
    return id;
  };

  const look = async (who: Person, saleId: string) =>
    (await api.call(who, 'GET', `/v1/sales/${saleId}`)).json<SaleBody>();
  const post = (who: Person, path: string, body?: Record<string, unknown>) =>
    api.call(who, 'POST', `/v1${path}`, body);

  /** The tables: where the sale is, its item, whose turn the dispute is, and what money has to move. */
  async function stateOf(saleId: string) {
    const [row] = await db
      .select({ sale: sales, item: items.saleState, dispute: disputes })
      .from(sales)
      .innerJoin(items, eq(items.id, sales.itemId))
      .leftJoin(disputes, eq(disputes.saleId, sales.id))
      .where(eq(sales.id, saleId));
    if (row === undefined) throw new Error('No sale');
    const { sale, item, dispute } = row;
    const money = await db.select().from(moneyMoves).where(eq(moneyMoves.saleId, saleId));
    return {
      sale: `${sale.state}/${sale.paymentState}`,
      item,
      dispute: dispute && [dispute.status, dispute.answer, dispute.decision],
      hoursLeft:
        sale.dueAt === null
          ? null
          : Math.round((sale.dueAt.getTime() - Date.now()) / (60 * MINUTE)),
      money: money.map(({ kind }) => kind).toSorted(),
    };
  }

  const suspend = (who: Person) =>
    db.update(users).set({ status: 'suspended' }).where(eq(users.id, who.id));

  return { addDeal, addDisputed, addPhotoOf, look, post, setDue, stateOf, suspend };
}

export const times = <T>(count: number, make: (index: number) => Promise<T>) =>
  Promise.all(Array.from({ length: count }, (_, index) => make(index)));
