import {
  addresses,
  chargebacks,
  type Database,
  disputeEvidence,
  disputes,
  items,
  sales,
  sellerAccounts,
  sellerMembers,
  shipments,
  type Transaction,
  writeAudit,
} from '@app/db';
import { and, asc, eq, sql } from 'drizzle-orm';

import { conflict } from './aftercare.ts';
import { buyers, owners } from './contacts.ts';
import type { ViewDependencies } from './deal-views.ts';
import { describeItems } from './deals.ts';
import { isReturnable, viewDispute } from './disputes.ts';
import { loadEvidence } from './evidence.ts';
import { noSuchDispute } from './sale-details.ts';
import { describeShipment } from './shipments.ts';

type Reader = Pick<Database, 'select'>;

const people = {
  buyer: { handle: buyers.handle, displayName: buyers.displayName, status: buyers.status },
  seller: { handle: owners.handle, displayName: owners.displayName, status: owners.status },
};

/** What waits for an admin, the oldest first. Nothing private: opening one is written down. */
export async function listWaiting(
  db: Reader,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const rows = await db
    .select({ dispute: disputes, sale: sales, ...people })
    .from(disputes)
    .innerJoin(sales, eq(sales.id, disputes.saleId))
    .innerJoin(buyers, eq(buyers.id, sales.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .where(
      and(
        eq(disputes.status, 'admin'),
        // The last one of a page can have been decided since.
        after === undefined
          ? undefined
          : sql`(${disputes.createdAt}, ${disputes.id}) > (select last.created_at, last.id from app.disputes last where last.id = ${after})`,
      ),
    )
    .orderBy(asc(disputes.createdAt), asc(disputes.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const known = await describeItems(
    db,
    page.map(({ sale }) => sale.itemId),
  );
  return {
    disputes: page.map(({ dispute, sale, buyer, seller }) => ({
      id: dispute.id,
      saleId: sale.id,
      title: known.get(sale.itemId)?.title ?? null,
      priceCents: sale.priceCents,
      reason: dispute.reason,
      answer: dispute.answer,
      openedAt: dispute.createdAt,
      buyer,
      seller,
    })),
    next: rows.length > limit ? (page.at(-1)?.dispute.id ?? null) : null,
  };
}

/**
 * The sale of a dispute. An admin who bought or sold the card, or works for the seller, must neither look nor
 * decide. It asks the table: for the staff of a suspended seller the loaded account has no membership.
 */
export async function findForeignDispute(
  db: Reader,
  adminId: string,
  disputeId: string,
): Promise<string> {
  const [found] = await db
    .select({
      saleId: sales.id,
      buyerId: sales.buyerId,
      soldBy: sales.soldBy,
      memberId: sellerMembers.userId,
    })
    .from(disputes)
    .innerJoin(sales, eq(sales.id, disputes.saleId))
    .leftJoin(
      sellerMembers,
      and(eq(sellerMembers.sellerId, sales.sellerId), eq(sellerMembers.userId, adminId)),
    )
    .where(eq(disputes.id, disputeId));
  if (found === undefined) throw noSuchDispute();
  // Whoever sold it can have left the seller since.
  if ([found.buyerId, found.soldBy, found.memberId].includes(adminId)) {
    throw conflict('own_deal', 'You are a part of this deal. Another admin has to look at it');
  }
  return found.saleId;
}

export const writeDown = (tx: Transaction, adminId: string, disputeId: string): Promise<void> =>
  writeAudit(tx, {
    actorId: adminId,
    action: 'dispute.read',
    entity: 'dispute',
    entityId: disputeId,
  });

/** All that helps to decide. Of the address only what the page of the carrier shows too. */
export async function loadCase({ db, storage, onUnavailable }: ViewDependencies, saleId: string) {
  const [row] = await db
    .select({
      dispute: disputes,
      sale: sales,
      itemRemovedAt: items.removedAt,
      ...people,
      sentTo: {
        city: addresses.city,
        region: addresses.region,
        postalCode: addresses.postalCode,
      },
    })
    .from(disputes)
    .innerJoin(sales, eq(sales.id, disputes.saleId))
    .innerJoin(items, eq(items.id, sales.itemId))
    .innerJoin(buyers, eq(buyers.id, sales.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .innerJoin(addresses, eq(addresses.id, sales.shipToId))
    .where(eq(sales.id, saleId));
  if (row === undefined) throw noSuchDispute();
  const { dispute, sale, itemRemovedAt, buyer, seller, sentTo } = row;
  // With the numbers that were corrected: someone can have done that only after the other side complained.
  const parcels = await db
    .select()
    .from(shipments)
    .where(eq(shipments.saleId, saleId))
    .orderBy(asc(shipments.shippedAt), asc(shipments.createdAt));
  const isOfSale = eq(disputeEvidence.saleId, saleId);
  return {
    ...viewDispute(dispute),
    sale: {
      id: saleId,
      title: (await describeItems(db, [sale.itemId])).get(sale.itemId)?.title ?? null,
      state: sale.state,
      paymentState: sale.paymentState,
      dueAt: sale.dueAt,
      priceCents: sale.priceCents,
      chargedCents: sale.chargedCents,
      soldAt: sale.soldAt,
      itemId: sale.itemId,
      itemRemovedAt,
    },
    buyer,
    seller,
    sentTo,
    canReturn: isReturnable(dispute),
    shipments: parcels.map((parcel) => ({
      ...describeShipment(parcel),
      direction: parcel.direction,
      replacedAt: parcel.replacedAt,
    })),
    photos: await loadEvidence(db, storage, isOfSale, onUnavailable),
    bankCases: await db
      .select({
        status: chargebacks.status,
        reason: chargebacks.reason,
        amountCents: chargebacks.amountCents,
        respondBy: chargebacks.respondBy,
      })
      .from(chargebacks)
      .where(eq(chargebacks.saleId, saleId))
      .orderBy(asc(chargebacks.createdAt)),
  };
}
