import { businessConfig } from '@app/config';
import { type JobSender, shipments, type Transaction, writeAudit } from '@app/db';
import {
  type Carrier,
  CARRIERS,
  cleanTrackingNumber,
  type DealSide,
  disputeAfter,
  isRunning,
  looksWrong,
  saleAfter,
  trackingUrl,
} from '@app/domain';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  type Actor,
  closeDispute,
  conflict,
  type Deal,
  type Direction,
  type Locked,
  markReceived,
  moveDeal,
  moveDispute,
  notYourTurn,
  parcelOf,
  saleOver,
  type Shipment,
} from './aftercare.ts';
import { badField, type HttpError } from './errors.ts';

const { windows, shipping } = businessConfig;

/** A parcel, or one that comes back. The number leads to a town, so it is as private as an address. */
export const shipmentSchema = z
  .object({
    carrier: z.enum(CARRIERS),
    trackingNumber: z.string().nullable().describe('null once the sale is over, like the link'),
    trackingUrl: z.string().nullable().describe('The public page of the carrier'),
    shippedAt: z.date(),
    deliveredAt: z.date().nullable(),
    deliveredBy: z
      .enum(['receiver', 'deadline'])
      .nullable()
      .describe('deadline: nobody said anything for so long that it counts as delivered'),
    signatureRequired: z.boolean(),
    looksWrong: z
      .boolean()
      .nullable()
      .describe(
        'Only for whoever sent it: ask them to look at the number again. It is only a hint',
      ),
  })
  .meta({ id: 'Shipment' });

/** The seller sends a card to the buyer, and the buyer sends it back. */
const directionFrom = (you: DealSide): Direction => (you === 'seller' ? 'to_buyer' : 'to_seller');

/**
 * A number can be corrected until the receiver says that the parcel is there. Also in a dispute: that it never
 * came is often when someone notices the mistake.
 */
export function canCorrect(deal: Deal, you: DealSide): boolean {
  const parcel = parcelOf(deal, directionFrom(you));
  return isRunning(deal.sale.state) && parcel !== undefined && parcel.deliveredBy !== 'receiver';
}

export function refuseShipping(
  { sale, dispute, openCases }: Deal,
  you: DealSide,
): HttpError | undefined {
  const isTurn =
    you === 'seller'
      ? saleAfter(sale, 'shipped') !== undefined
      : dispute !== undefined && disputeAfter(dispute.status, 'return_sent') !== undefined;
  if (!isTurn) return isRunning(sale.state) ? notYourTurn() : saleOver();
  if (you === 'seller' && openCases.some((one) => !one.isRefundable)) {
    return conflict(
      'payment_disputed',
      'The bank of the buyer is asking for the money back. Do not send the card',
    );
  }
  return undefined;
}

/** @returns whether anything is new. The same number again changes nothing, whatever happened since. */
export async function addShipment(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked,
  { id: actorId, you }: Actor,
  typed: { carrier: Carrier; trackingNumber: string; signatureOrdered?: boolean | undefined },
): Promise<boolean> {
  const { carrier } = typed;
  const trackingNumber = cleanTrackingNumber(carrier, typed.trackingNumber);
  if (trackingNumber === undefined) throw badField('/trackingNumber', 'not_a_number');
  const direction = directionFrom(you);
  const known = parcelOf(deal, direction);
  if (known?.carrier === carrier && known.trackingNumber === trackingNumber) return false;
  const parcel = { saleId: deal.sale.id, direction, carrier, trackingNumber };

  if (known !== undefined && canCorrect(deal, you)) {
    await tx
      .update(shipments)
      .set({ replacedAt: sql`now()` })
      .where(eq(shipments.id, known.id));
    const { shippedAt, signatureRequired, deliveredAt, deliveredBy } = known;
    const same = { shippedAt, signatureRequired, deliveredAt, deliveredBy };
    await tx.insert(shipments).values({ ...parcel, ...same });
    await writeAudit(tx, {
      actorId,
      action: 'sale.tracking_corrected',
      entity: 'sale',
      entityId: deal.sale.id,
      after: { direction, carrier },
    });
    return true;
  }

  const refusal = refuseShipping(deal, you);
  if (refusal !== undefined) throw refusal;
  const signatureRequired =
    shipping.signatureFromCents !== null && deal.sale.priceCents >= shipping.signatureFromCents;
  if (signatureRequired && typed.signatureOrdered !== true) {
    throw conflict('signature_required', 'A card of this price has to be signed for');
  }
  await tx.insert(shipments).values({ ...parcel, signatureRequired, shippedAt: sql`now()` });
  const { dispute } = deal;
  if (you === 'seller' || dispute === undefined) {
    await moveDeal(tx, jobs, deal, 'shipped', actorId);
  } else {
    // For the way, and for the seller to look at what came back.
    const minutes = windows.deliveryMinutes + windows.inspectionMinutes;
    await moveDispute(tx, { ...deal, dispute }, actorId, { status: 'returning' }, minutes);
  }
  return true;
}

export function refuseReceipt({ sale, dispute }: Deal, you: DealSide): HttpError | undefined {
  const isAwaited =
    you === 'buyer' ? saleAfter(sale, 'delivered') !== undefined : dispute?.status === 'returning';
  if (isAwaited) return undefined;
  if (!isRunning(sale.state)) return saleOver();
  return you === 'buyer' && dispute !== undefined
    ? conflict('dispute_open', 'Withdraw the dispute, or give another reason')
    : conflict('not_shipped', 'Nothing is on its way to you');
}

/** Whoever waits for a parcel has it. It never takes the word of the sender for it (D29). */
export async function confirmReceipt(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked,
  { id: actorId, you }: Actor,
): Promise<void> {
  const direction = directionFrom(you === 'buyer' ? 'seller' : 'buyer');
  const deliveredBy = parcelOf(deal, direction)?.deliveredBy;
  if (deliveredBy === 'receiver') return; // the same again
  if (deliveredBy === 'deadline' && deal.sale.state === 'delivered') {
    // Their 48 hours go on. From now on it cannot be one that never came.
    await markReceived(tx, deal.sale.id, direction);
    return writeAudit(tx, {
      actorId,
      action: 'sale.received',
      entity: 'sale',
      entityId: deal.sale.id,
    });
  }
  const refusal = refuseReceipt(deal, you);
  if (refusal !== undefined) throw refusal;
  await markReceived(tx, deal.sale.id, direction);
  const { dispute } = deal;
  if (you === 'buyer' || dispute === undefined) {
    await moveDeal(tx, jobs, deal, 'delivered', actorId);
  } else {
    await closeDispute(tx, jobs, { ...deal, dispute }, actorId, 'refunded');
  }
}

export function viewShipment(
  deal: Deal,
  direction: Direction,
  you: DealSide,
): z.input<typeof shipmentSchema> | null {
  const parcel = parcelOf(deal, direction);
  if (parcel === undefined) return null;
  const isShown = isRunning(deal.sale.state);
  return {
    ...describeShipment(parcel),
    ...(!isShown && { trackingNumber: null, trackingUrl: null }),
    looksWrong:
      isShown && directionFrom(you) === direction
        ? looksWrong(parcel.carrier, parcel.trackingNumber)
        : null,
  };
}

/** With the number. Only for the two sides while the deal goes on, and for an admin who decides. */
export function describeShipment(parcel: Shipment) {
  return {
    carrier: parcel.carrier,
    trackingNumber: parcel.trackingNumber,
    trackingUrl: trackingUrl(parcel.carrier, parcel.trackingNumber),
    shippedAt: parcel.shippedAt,
    deliveredAt: parcel.deliveredAt,
    deliveredBy: parcel.deliveredBy,
    signatureRequired: parcel.signatureRequired,
  };
}
