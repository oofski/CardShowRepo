import type {
  AdminCase,
  AdminItem,
  AdminUser,
  DisputeCase,
  ReportCase,
  WaitingDispute,
} from '../../api/schema.ts';
import { money } from '../../text/money.ts';

/** What people report, in short and for us. What the person reads stands in people/notice-texts.ts. */
export const REASON_NAMES: Record<ReportCase['reasons'][number], string> = {
  scam: 'Scam',
  fake: 'Fake card',
  stolen: 'Stolen',
  wrong_card: 'Another card than it says',
  gone: 'Not there any more',
  impersonation: 'Pretends to be somebody else',
  abuse: 'Insult or threat',
  spam: 'Advertising',
  other: 'Something else',
  same_cert: 'Same certificate number as another slab',
  photo_of_other: 'A photo shows the certificate number of another slab',
};

export const SUBJECT_NAMES: Record<AdminCase['subject'], string> = {
  item: 'Card',
  message: 'Message',
  person: 'Person',
  rating: 'Rating',
};

export const DECIDED: Record<NonNullable<AdminCase['reports'][number]['decision']>, string> = {
  none: 'Nothing was done',
  removed: 'Taken down',
  warned: 'Warned',
  suspended: 'Account locked',
};

export const FLAGS: Record<AdminItem['flags'][number], string> = {
  cert_not_found: 'The grader does not know this number.',
  cert_inactive: 'The grader has withdrawn this number.',
  grade_differs: 'The grader has another grade for it.',
  photo_differs: 'A photo shows another number.',
};

export const SEEN_BY: Record<AdminItem['visibility'], string> = {
  private: 'Only the seller',
  teaser: 'Everyone, as coming soon',
  next_show: 'Everyone, for the next show',
  live: 'Everyone, for sale now',
};

/** Of an item, and of a sale. */
export const SALE_STATES: Record<
  AdminItem['saleState'] | AdminUser['sales'][number]['state'],
  string
> = {
  available: 'Not sold',
  reserved: 'On hold, or not paid yet',
  sold: 'Paid, and not sent yet',
  shipped: 'On its way',
  delivered: 'Arrived',
  disputed: 'There is a problem',
  completed: 'Complete',
  refunded: 'The buyer got the money back',
  cancelled: 'Cancelled',
};

export const PROBLEMS: Record<WaitingDispute['reason'], string> = {
  damaged: 'It came damaged',
  fake: 'It is fake',
  wrong_item: 'It is another card',
  not_received: 'It never came',
  check: 'We look at this sale ourselves',
};

export const ANSWERS: Record<NonNullable<WaitingDispute['answer']>, string> = {
  refund: 'The seller gives the money back.',
  return: 'The seller wants the card back first.',
  contest: 'The seller does not agree.',
  none: 'The seller did not answer in time.',
};

export type Decision = 'refund' | 'return' | 'complete';

/** What a decision about a problem does. It is said before, because two of them cannot be taken back. */
export function effectOf(
  decision: Decision,
  { sale, reason, shipments }: Pick<DisputeCase, 'sale' | 'reason' | 'shipments'>,
): string {
  const paid = money(sale.chargedCents);
  if (decision === 'complete') {
    return `The buyer paid ${paid}. The seller gets it, less the fees. This is final.`;
  }
  if (decision === 'return') {
    return `${paid}. The buyer has some days to send the card back, and sees the address of the seller. Then they get all the money back. If they send nothing, the seller is paid.`;
  }
  const isSentBack = shipments.some(({ direction }) => direction === 'to_seller');
  let card = ' and keeps the card.';
  if (isSentBack) card = '. The card was sent back to the seller.';
  else if (reason === 'not_received') card = '.';
  return `${paid}. The buyer gets all the money back${card} This is final.`;
}

/** What an admin can write to somebody, at the most. */
export const NOTE_LENGTH = 1_000;
