import {
  chargebacks,
  type Database,
  disputes,
  items,
  type JobSender,
  type LockedSale,
  lockSale,
  moveSale,
  ratings,
  type SaleRow,
  sales,
  shipments,
  tell,
  type Transaction,
  writeAudit,
} from '@app/db';
import { DEAL_SIDES, dealNews, type DealSide, type SaleChange } from '@app/domain';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';

import { HttpError, type Problem } from './errors.ts';

// What parcels, disputes and ratings of a sale have in common.

export type Dispute = typeof disputes.$inferSelect;
export type Shipment = typeof shipments.$inferSelect;
export type Direction = Shipment['direction'];

/**
 * All that the rules ask about a deal that is paid. A rule gives the refusal or undefined. The routes ask it
 * under the lock, and the page of a sale asks the same rules for what someone can do now.
 */
export interface Deal {
  sale: SaleRow;
  /** Of the database, whose clock decides about every deadline. */
  now: Date;
  /** When we took the item down. The seller is then not paid before an admin has decided (D34). */
  removedAt: Date | null;
  /** The present parcel in each direction. */
  shipments: Shipment[];
  dispute: Dispute | undefined;
  /** What the bank of the buyer has not decided yet. */
  openCases: { isRefundable: boolean }[];
  ratings: (typeof ratings.$inferSelect)[];
}
export interface DisputedDeal extends Deal {
  dispute: Dispute;
}
export type Locked<D extends Deal = Deal> = D & Pick<LockedSale, 'item'>;

export interface Actor {
  id: string;
  /** Which side they are on. Staff act for the seller. */
  you: DealSide;
}

export async function readDeal(db: Pick<Database, 'select'>, sale: SaleRow): Promise<Deal> {
  const [found] = await db
    .select({ now: sql<Date>`now()`.mapWith(sales.createdAt), removedAt: items.removedAt })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .where(eq(sales.id, sale.id));
  if (found === undefined) throw new Error('The sale is gone');
  const [dispute] = await db.select().from(disputes).where(eq(disputes.saleId, sale.id));
  return {
    sale,
    ...found,
    dispute,
    shipments: await db
      .select()
      .from(shipments)
      .where(and(eq(shipments.saleId, sale.id), isNull(shipments.replacedAt))),
    openCases: await db
      .select({ isRefundable: chargebacks.isRefundable })
      .from(chargebacks)
      .where(and(eq(chargebacks.saleId, sale.id), eq(chargebacks.status, 'open'))),
    ratings: await db.select().from(ratings).where(eq(ratings.saleId, sale.id)),
  };
}

/** A deal as it is once nobody else can change it. The caller knows that there is one. */
export async function lockDeal(tx: Transaction, saleId: string): Promise<Locked> {
  const locked = await lockSale(tx, saleId);
  if (locked === undefined) throw new Error('The sale is gone');
  return { item: locked.item, ...(await readDeal(tx, locked.sale)) };
}

export const parcelOf = ({ shipments: all }: Deal, direction: Direction): Shipment | undefined =>
  all.find((shipment) => shipment.direction === direction);

export const conflict = (code: string, message: string, details?: Problem[]) =>
  new HttpError(409, code, message, details);
export const notYourTurn = () => conflict('not_your_turn', 'It is the turn of the other side');
export const saleOver = () => conflict('sale_over', 'This sale is over');

/** The rules have allowed it, so anything else is a mistake of ours. */
export async function moveDeal(
  tx: Transaction,
  jobs: JobSender,
  { item, sale }: Locked,
  change: SaleChange,
  actorId: string,
): Promise<void> {
  if ((await moveSale(tx, jobs, { item, sale, change, actorId })) === undefined) {
    throw new Error(`A sale could not take the step ${change}`);
  }
}

/** Changes a dispute without ending it. It then waits for someone else, for this long, and they learn of it. */
export async function moveDispute(
  tx: Transaction,
  deal: DisputedDeal,
  actorId: string,
  values: PgUpdateSetSource<typeof disputes>,
  minutes: number,
): Promise<void> {
  await changeDispute(tx, deal, actorId, values);
  await tx
    .update(sales)
    .set({ dueAt: sql`now() + make_interval(mins => ${minutes})` })
    .where(eq(sales.id, deal.sale.id));
  await tellOfDispute(tx, deal, actorId);
}

/** Both sides, without the one that has done something. An admin is on neither. */
export async function tellOfDispute(
  tx: Transaction,
  { sale }: DisputedDeal,
  actorId: string,
): Promise<void> {
  const about = { kind: 'dispute', groupId: sale.id, refId: sale.id, by: actorId } as const;
  await tell(tx, dealNews(about, DEAL_SIDES, sale));
}

export async function closeDispute(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked<DisputedDeal>,
  actorId: string,
  decision: 'refunded' | 'rejected' | 'withdrawn',
  values: PgUpdateSetSource<typeof disputes> = {},
): Promise<void> {
  const end = { status: 'closed', decision, closedAt: sql`now()` } as const;
  await changeDispute(tx, deal, actorId, { ...values, ...end });
  const change = decision === 'refunded' ? 'dispute_refunded' : 'dispute_rejected';
  await moveDeal(tx, jobs, deal, change, actorId);
}

export async function changeDispute(
  tx: Transaction,
  { dispute }: DisputedDeal,
  actorId: string,
  values: PgUpdateSetSource<typeof disputes>,
): Promise<void> {
  const [changed] = await tx
    .update(disputes)
    .set(values)
    .where(eq(disputes.id, dispute.id))
    .returning();
  if (changed === undefined) throw new Error('The dispute is gone');
  // Never the notes: they are as private as messages.
  const facts = ({ status, reason, answer, decision }: Dispute) => ({
    status,
    reason,
    answer,
    decision,
  });
  await writeAudit(tx, {
    actorId,
    action: 'dispute.changed',
    entity: 'dispute',
    entityId: dispute.id,
    before: facts(dispute),
    after: facts(changed),
  });
}

/** Whoever gets a parcel has it. When the clock had assumed that before, the time stays. */
export async function markReceived(
  tx: Transaction,
  saleId: string,
  direction: Direction,
): Promise<void> {
  await tx
    .update(shipments)
    .set({ deliveredAt: sql`coalesce(${shipments.deliveredAt}, now())`, deliveredBy: 'receiver' })
    .where(
      and(
        eq(shipments.saleId, saleId),
        eq(shipments.direction, direction),
        isNull(shipments.replacedAt),
      ),
    );
}
