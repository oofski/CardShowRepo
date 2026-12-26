import { businessConfig } from '@app/config';
import {
  addresses,
  disputeEvidence,
  disputes,
  type JobSender,
  sellerAccounts,
  type Transaction,
  writeAudit,
} from '@app/db';
import {
  DISPUTE_ANSWERS,
  DISPUTE_DECISIONS,
  DISPUTE_REASONS,
  DISPUTE_STATES,
  disputeAfter,
  isRunning,
  saleAfter,
} from '@app/domain';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import {
  type Actor,
  changeDispute,
  closeDispute,
  conflict,
  type Deal,
  type Dispute,
  type DisputedDeal,
  type Locked,
  markReceived,
  moveDeal,
  moveDispute,
  notYourTurn,
  parcelOf,
  tellOfDispute,
} from './aftercare.ts';
import type { HttpError } from './errors.ts';
import { idSchema } from './fields.ts';

const { windows } = businessConfig;

/** What a buyer can report. Only the clock opens a check. */
export const REPORTED = ['damaged', 'fake', 'wrong_item', 'not_received'] as const;
type Reported = (typeof REPORTED)[number];
/** Only these cards are there, and can go back (TRUST-3). */
export const isReturnable = ({ reason, returnToId }: Dispute): boolean =>
  ['damaged', 'fake', 'wrong_item'].includes(reason) && returnToId === null;

/** What both sides see of it. */
export const disputeSchema = z
  .object({
    id: idSchema,
    reason: z
      .enum(DISPUTE_REASONS)
      .describe('check: we look at this sale ourselves. Say no more than that to both sides'),
    note: z.string().nullable().describe('What the buyer wrote. null for a check'),
    status: z
      .enum(DISPUTE_STATES)
      .describe(
        'Whom it waits for: the seller, an admin, the buyer (return: send the card back), or both ' +
          '(returning: the card is on its way back)',
      ),
    answer: z
      .enum(DISPUTE_ANSWERS)
      .nullable()
      .describe('What the seller said last. none: nothing in time'),
    answerNote: z.string().nullable(),
    decision: z.enum(DISPUTE_DECISIONS).nullable().describe('How it ended'),
    decisionNote: z.string().nullable().describe('What an admin wrote to both sides'),
    openedAt: z.date(),
    closedAt: z.date().nullable(),
  })
  .meta({ id: 'Dispute' });

export const viewDispute = (dispute: Dispute): z.input<typeof disputeSchema> => ({
  id: dispute.id,
  reason: dispute.reason,
  note: dispute.note,
  status: dispute.status,
  answer: dispute.answer,
  answerNote: dispute.answerNote,
  decision: dispute.decision,
  decisionNote: dispute.decisionNote,
  openedAt: dispute.createdAt,
  closedAt: dispute.closedAt,
});

/** A sale can have one dispute. The only other try is for a parcel that came after all. */
export function refuseReport(deal: Deal, reason: Reported): HttpError | undefined {
  const { sale, now, dispute } = deal;
  if (!isRunning(sale.state)) return conflict('too_late', 'This sale is over');
  if (dispute !== undefined) {
    const cameAfterAll = dispute.reason === 'not_received' && reason !== 'not_received';
    return cameAfterAll ? undefined : conflict('dispute_open', 'There is a dispute already');
  }
  if (saleAfter(sale, 'dispute_opened') === undefined) {
    return conflict('not_shipped', 'It has not been sent yet');
  }
  // The job that ends the sale can be a little late. The buyer cannot use that.
  if (sale.state === 'delivered' && sale.dueAt !== null && sale.dueAt <= now) {
    return conflict('too_late', 'The time to report a problem is over');
  }
  const parcel = parcelOf(deal, 'to_buyer');
  if (reason !== 'not_received' || parcel === undefined) return undefined;
  if (parcel.deliveredBy === 'receiver') {
    return conflict('already_received', 'You have said that it is there');
  }
  const from = new Date(parcel.shippedAt.getTime() + windows.notReceivedAfterMinutes * 60_000);
  if (from <= now) return undefined;
  const details = [{ path: '/reason', issue: 'too_early', known: from.toISOString() }];
  return conflict('too_early', 'It can still be on its way', details);
}

/** @returns whether there is a new dispute. The same reason again changes nothing. */
export async function reportProblem(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked,
  { id: actorId, you }: Actor,
  { reason, note }: { reason: Reported; note: string },
): Promise<boolean> {
  if (you !== 'buyer') throw notYourTurn();
  const { sale, dispute } = deal;
  if (dispute?.reason === reason) return false;
  const refusal = refuseReport(deal, reason);
  if (refusal !== undefined) throw refusal;
  if (reason !== 'not_received') {
    if ((await countPhotos(tx, sale.id)) === 0) {
      throw conflict('photo_required', 'Add a photo that shows the problem first');
    }
    await markReceived(tx, sale.id, 'to_buyer');
  }

  if (dispute !== undefined) {
    // What the seller said was about another problem.
    const again = { reason, note, status: 'seller', answer: null, answerNote: null } as const;
    const minutes = windows.disputeAnswerMinutes;
    await moveDispute(tx, { ...deal, dispute }, actorId, again, minutes);
    return false;
  }
  const [opened] = await tx
    .insert(disputes)
    .values({ saleId: sale.id, reason, note, status: 'seller' })
    .returning({ id: disputes.id });
  if (opened === undefined) throw new Error('The dispute was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'dispute.opened',
    entity: 'dispute',
    entityId: opened.id,
    after: { saleId: sale.id, reason, status: 'seller' },
  });
  await moveDeal(tx, jobs, deal, 'dispute_opened', actorId);
  return true;
}

/** Of the buyer. One that a worker still looks at counts, and one that was never uploaded does not. */
const countPhotos = (tx: Transaction, saleId: string): Promise<number> =>
  tx.$count(
    disputeEvidence,
    and(
      eq(disputeEvidence.saleId, saleId),
      eq(disputeEvidence.side, 'buyer'),
      inArray(disputeEvidence.status, ['processing', 'ready']),
    ),
  );

export const ANSWERS = ['refund', 'return', 'contest'] as const;
type Answer = (typeof ANSWERS)[number];
const EVENT_OF = { refund: 'refunded', return: 'return_agreed', contest: 'contested' } as const;

const disputeClosed = () => conflict('dispute_closed', 'This dispute is over');
const notReturnable = () => conflict('not_returnable', 'This card cannot be sent back');
const notYours = () => conflict('not_yours', 'We are checking this sale');

export function refuseAnswer(dispute: Dispute, answer: Answer): HttpError | undefined {
  if (dispute.status === 'closed') return disputeClosed();
  if (answer === 'return' && !isReturnable(dispute)) return notReturnable();
  // Later than the three days, and no admin has decided yet.
  const isLate = answer === 'contest' && dispute.status === 'admin' && dispute.answer === 'none';
  return isLate || disputeAfter(dispute.status, EVENT_OF[answer]) !== undefined
    ? undefined
    : notYourTurn();
}

export async function answerDispute(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked<DisputedDeal>,
  { id: actorId, you }: Actor,
  { answer, note }: { answer: Answer; note?: string | undefined },
): Promise<void> {
  if (you !== 'seller') throw notYourTurn();
  const { dispute } = deal;
  const refusal = refuseAnswer(dispute, answer);
  if (refusal !== undefined) {
    if (dispute.answer === answer) return; // the same again
    throw refusal;
  }
  const said = { answer, answerNote: note ?? null };
  switch (answer) {
    case 'refund':
      return closeDispute(tx, jobs, deal, actorId, 'refunded', said);
    case 'return':
      return askForReturn(tx, deal, actorId, said);
    case 'contest':
      if (dispute.status === 'admin') {
        // Late, so it still waits for the admin, and for no longer than before.
        await changeDispute(tx, deal, actorId, said);
        return tellOfDispute(tx, deal, actorId);
      }
      return moveDispute(
        tx,
        deal,
        actorId,
        { ...said, status: 'admin' },
        windows.adminReminderMinutes,
      );
  }
}

/** To the owner of the seller account. The buyer sees the address until the card is back. */
async function askForReturn(
  tx: Transaction,
  deal: DisputedDeal,
  actorId: string,
  values: Partial<typeof disputes.$inferInsert>,
): Promise<void> {
  const [address] = await tx
    .select({ id: addresses.id })
    .from(addresses)
    .innerJoin(sellerAccounts, eq(sellerAccounts.ownerUserId, addresses.userId))
    .where(and(eq(sellerAccounts.id, deal.sale.sellerId), isNull(addresses.replacedAt)));
  if (address === undefined) {
    throw conflict('address_required', 'The owner of the seller account has no address yet');
  }
  const asked = { ...values, status: 'return', returnToId: address.id } as const;
  await moveDispute(tx, deal, actorId, asked, windows.returnMinutes);
}

/**
 * Not once the card has gone back, whoever the dispute waits for: the seller would have it and the money. Nor for a
 * card that we have taken down: it can be a fake, and the two can belong together. From each state it comes to an
 * admin or to a refund.
 */
export function refuseWithdrawal(deal: DisputedDeal): HttpError | undefined {
  const { reason, status } = deal.dispute;
  if (reason === 'check') return notYours();
  if (status === 'closed') return disputeClosed();
  if (parcelOf(deal, 'to_seller') !== undefined) {
    return conflict('return_sent', 'You have sent the card back');
  }
  return deal.removedAt === null ? undefined : notYours();
}

/** All is well after all. The seller gets the money. */
export async function withdrawDispute(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked<DisputedDeal>,
  { id: actorId, you }: Actor,
): Promise<void> {
  if (you !== 'buyer') throw notYourTurn();
  if (deal.dispute.decision === 'withdrawn') return;
  const refusal = refuseWithdrawal(deal);
  if (refusal !== undefined) throw refusal;
  await closeDispute(tx, jobs, deal, actorId, 'withdrawn');
}

export const ADMIN_DECISIONS = ['refund', 'return', 'complete'] as const;
type AdminDecision = (typeof ADMIN_DECISIONS)[number];

/** What this dispute says that an admin has decided. After a return it can still end in another way. */
function lastDecision({ decidedBy, decision }: Dispute): AdminDecision | undefined {
  if (decidedBy === null) return undefined;
  if (decision === null) return 'return';
  return decision === 'refunded' ? 'refund' : 'complete';
}

/** The caller has checked that this admin is no part of the deal. */
export async function decideDispute(
  tx: Transaction,
  jobs: JobSender,
  deal: Locked<DisputedDeal>,
  adminId: string,
  { decision, note }: { decision: AdminDecision; note: string },
): Promise<void> {
  const { dispute } = deal;
  if (dispute.status !== 'admin') {
    const last = lastDecision(dispute);
    if (last === decision && dispute.decidedBy === adminId) return; // the same again
    if (last === undefined && dispute.status !== 'closed') throw notYourTurn();
    const known = last ?? dispute.decision ?? 'closed';
    const details = [{ path: '/decision', issue: 'already_decided', known }];
    throw conflict('already_decided', 'This dispute is decided', details);
  }
  const said = { decidedBy: adminId, decisionNote: note };
  if (decision === 'return') {
    if (!isReturnable(dispute)) throw notReturnable();
    return askForReturn(tx, deal, adminId, said);
  }
  return closeDispute(
    tx,
    jobs,
    deal,
    adminId,
    decision === 'refund' ? 'refunded' : 'rejected',
    said,
  );
}
