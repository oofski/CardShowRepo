import type { Bid, BidForSeller, DisputePhoto, Offer, Sale, SaleDetail } from '../api/schema.ts';
import { otherText } from '../api/refusals.ts';
import { money } from './money.ts';
import { NO_MONEY_HERE } from './no-money.ts';
import { timeText } from './times.ts';

/** How something is now, and after that who has to do what, and until when. Together they are what a page says. */
export interface State {
  text: string;
  next?: string | undefined;
}
type Side = Offer['you'];
type Both<T = string> = Record<Side, T>;
type Dispute = NonNullable<SaleDetail['dispute']>;

const both = (text: string): Both => ({ buyer: text, seller: text });

/** The API can have a new value while an old app is open. The types say that every value of today has its text. */
const find = <Key extends string, T>(table: Record<Key, T>, key: Key): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;
export const NOT_KNOWN = 'Something is new here. Load the app again to see it.';

/** 30 minutes, 48 hours, 3 days. From the settings of the API, which are minutes. */
export function spanText(minutes: number | undefined): string {
  if (minutes === undefined) return 'a short time';
  // Never rounded: somebody may count on it.
  if (minutes > 2_880 && minutes % 1_440 === 0) return `${minutes / 1_440} days`;
  return minutes >= 120 && minutes % 60 === 0 ? `${minutes / 60} hours` : `${minutes} minutes`;
}

/** What a buyer pays in all. */
export const totalOf = ({
  amountCents,
  shippingCents,
}: Pick<Offer, 'amountCents' | 'shippingCents'>) => amountCents + shippingCents;

/** $380, or online also who pays for shipping. */
export function amountText({
  amountCents,
  shippingPaidBy,
  shippingCents,
}: Pick<Offer, 'amountCents' | 'shippingPaidBy' | 'shippingCents'>): string {
  if (shippingPaidBy === null) return money(amountCents);
  return shippingPaidBy === 'buyer'
    ? `${money(amountCents)} and ${money(shippingCents)} for shipping`
    : `${money(amountCents)}, shipping included`;
}

// ---- Offers and holds ----

/** `made`: this side has made the offer that is over. */
const OFFER_OVER: Record<'countered' | 'declined' | 'withdrawn', { made: string; got: string }> = {
  countered: { made: 'They answered with another price.', got: 'You answered with another price.' },
  declined: { made: 'They said no.', got: 'You said no.' },
  withdrawn: { made: 'You took it back.', got: 'They took it back.' },
};
/** other_accepted can be a bid of the same buyer, so nobody says that somebody else has it. */
const EXPIRED: Record<NonNullable<Offer['expiredBecause']>, Both> = {
  time: both('The time ran out.'),
  other_accepted: {
    buyer: 'The seller has agreed on something else for this card.',
    seller: 'You have agreed on something else for this card.',
  },
  sold: both('It was sold.'),
  price_lowered: {
    buyer: 'The price is lower now. Look again.',
    seller: 'The price was lowered, so this offer ended.',
  },
  item_changed: {
    buyer: 'The seller changed the card. Look again.',
    seller: 'The card was changed, so this offer ended.',
  },
  unavailable: both('It is not for sale any more.'),
};
type HoldEnd = NonNullable<NonNullable<Offer['hold']>['endedBecause']>;
const HOLD_OVER: Record<HoldEnd, Both<(name: string) => string>> = {
  expired: {
    buyer: () => 'The time ran out.',
    seller: (name) => `${name} did not come in time.`,
  },
  cancelled_by_buyer: { buyer: () => 'You let it go.', seller: (name) => `${name} let it go.` },
  cancelled_by_seller: {
    buyer: () => 'The seller ended the hold.',
    seller: () => 'You ended the hold.',
  },
  sold: { buyer: () => 'You bought it.', seller: (name) => `Sold to ${name}.` },
  sold_to_other: {
    buyer: () => 'It was sold to somebody else.',
    seller: () => 'You sold it to somebody else.',
  },
  payment_failed: {
    buyer: () => 'The payment did not work.',
    seller: () => 'The buyer did not pay.',
  },
};

/** The same for a card that is only shown in a collection. All that is missing here is said as above. */
const SHOWN_EXPIRED: Partial<typeof EXPIRED> = {
  other_accepted: {
    buyer: 'The owner has agreed on something else for this card.',
    seller: EXPIRED.other_accepted.seller,
  },
  item_changed: {
    buyer: 'The owner changed the card. Look again.',
    seller: EXPIRED.item_changed.seller,
  },
  // Hidden, switched off, taken out, for sale by now, or taken down by us. Nobody learns which.
  unavailable: both('This card takes no offers in the collection any more.'),
};
/** Whether it takes offers again only its owner decides, and they can have switched that off or hidden it meanwhile. */
const NOT_HELD = () => 'The time ran out, and it is not held any more.';
const SHOWN_HOLD_OVER: Partial<typeof HOLD_OVER> = {
  expired: { buyer: NOT_HELD, seller: NOT_HELD },
  cancelled_by_seller: {
    buyer: (name) => `${name} ended the hold.`,
    seller: HOLD_OVER.cancelled_by_seller.seller,
  },
  sold: {
    buyer: (name) => `Done. ${name} says that you have the card.`,
    seller: (name) => `Done. ${name} has the card.`,
  },
};

interface AboutOffer {
  /** Where the seller is, such as Booth 214. */
  table?: string | undefined;
  /** What was paid at the table. It can be less than the offer, which does not say so. */
  paidCents?: number | undefined;
  /** It began online, and nobody can pay online any more. */
  isStuck?: boolean;
}

export function offerState(offer: Offer, now: number, about: AboutOffer = {}): State {
  const { you, other, status, madeBy, expiredBecause, hold, isYourTurn, askingPriceCents } = offer;
  const name = other.displayName;
  const { inCollection } = offer;
  switch (status) {
    case 'open': {
      const until = timeText(offer.expiresAt, now);
      if (!isYourTurn) return sentOffer(offer, until, about.isStuck);
      const asker = inCollection ? name : 'The seller';
      const theirs = `${you === 'buyer' ? `${asker} asks` : `${name} offers`} ${amountText(offer)}.`;
      const yours = askingPriceCents === null ? '' : ` You ask ${money(askingPriceCents)}.`;
      return { text: theirs + yours, next: `You have until ${until}.` };
    }
    case 'accepted': {
      const sale = saleOfOffer(offer, about.paidCents);
      if (sale !== undefined) return saleState(sale, now);
      if (hold?.isActive) {
        return inCollection ? heldCard(offer, now) : heldOffer(offer, now, about.table);
      }
      const ended = hold?.endedBecause;
      if (ended === null || ended === undefined) return { text: 'The hold is over.' };
      const over = (inCollection ? SHOWN_HOLD_OVER[ended] : undefined) ?? find(HOLD_OVER, ended);
      return { text: over?.[you](name) ?? NOT_KNOWN, next: lateNext(offer) };
    }
    case 'expired': {
      const because = expiredBecause ?? 'time';
      const over = (inCollection ? SHOWN_EXPIRED[because] : undefined) ?? find(EXPIRED, because);
      return { text: over?.[you] ?? NOT_KNOWN };
    }
    case 'countered':
    case 'declined':
    case 'withdrawn':
      return { text: OFFER_OVER[status][madeBy === you ? 'made' : 'got'] };
    default:
      return { text: NOT_KNOWN };
  }
}

function sentOffer(offer: Offer, until: string, isStuck = false): State {
  if (offer.you === 'seller') {
    return {
      text: `You asked for ${amountText(offer)}.`,
      next: `${offer.other.displayName} has until ${until}.`,
    };
  }
  const isOnline = offer.channel === 'online';
  const next = isOnline
    ? `When they say yes, your card is charged ${money(totalOf(offer))} at once.`
    : 'Nothing is held yet.';
  return {
    text: `Offer sent: ${amountText(offer)}.`,
    next: `They have until ${until}.${isStuck ? '' : ` ${next}`}`,
  };
}

function heldOffer(
  { you, other, amountCents, hold }: Offer,
  now: number,
  table = 'the booth of the seller',
): State {
  const until = hold?.expiresAt ? ` until ${timeText(hold.expiresAt, now)}` : '';
  return you === 'buyer'
    ? {
        text: `It is yours${until}.`,
        next: `Pay ${money(amountCents)} at ${table} and show this page.`,
      }
    : {
        text: `On hold for ${other.displayName}${until}.`,
        next: `They come to your booth and pay ${money(amountCents)}.`,
      };
}

/** The two can need longer than the card was held, for example when it is sent. Then it is theirs to say. */
function lateNext({ you, other, hold, inCollection, canBeDone, canWrite }: Offer) {
  if (!inCollection || hold?.endedBecause !== 'expired') return undefined;
  if (canBeDone) return `If ${other.displayName} has the card, say here that it is done.`;
  return you === 'buyer' && canWrite
    ? `If you have paid for it already, write to ${other.displayName}.`
    : undefined;
}

/** A card that was only shown. There is no table and no price, so the two have to agree on all the rest. */
function heldCard({ you, other, amountCents, hold, canWrite }: Offer, now: number): State {
  const until = hold?.expiresAt ? ` until ${timeText(hold.expiresAt, now)}` : '';
  const [whom, they] = you === 'buyer' ? [other.displayName, 'you'] : ['them', 'they'];
  const how = canWrite
    ? `Arrange with ${whom} in your messages how ${they} pay and how ${they} get the card. The two of you do this yourselves: ${NO_MONEY_HERE}`
    : 'You cannot write to each other any more. You can end the hold.';
  const next = `You agreed on ${money(amountCents)}. ${how}`;
  return you === 'buyer'
    ? { text: `It is held for you${until}.`, next }
    : {
        text: `On hold for ${other.displayName}${until}.`,
        next: `${next} When they have the card, say here that it is done.`,
      };
}

// ---- Sales ----

/** What an offer, a list and the page of a sale know in common. */
export type AboutSale = Pick<Sale, 'you' | 'channel' | 'state' | 'paymentState' | 'dueAt'> & {
  other: { displayName: string } | null;
  endedBecause?: Sale['endedBecause'];
  /** Missing when nobody has said what was paid. */
  priceCents?: number | undefined;
  paymentProblem?: SaleDetail['paymentProblem'];
  dispute?: Pick<Dispute, 'reason' | 'status'> | null;
  /** Only in a list. */
  isYourTurn?: boolean;
  /** Only on the page of a sale, like the one below. */
  actions?: SaleDetail['actions'];
  isBankDisputeOpen?: boolean;
};

/** Where it was bought in the end: whoever has offered online can still come to the table and pay there. */
export const channelOf = ({ channel, sale }: Pick<Offer, 'channel' | 'sale'>): Sale['channel'] =>
  sale?.paymentState === 'none' ? 'booth' : channel;

/** What came of an offer, once there is something. */
export function saleOfOffer(offer: Offer, paidCents?: number): AboutSale | undefined {
  const { you, other, sale } = offer;
  const channel = channelOf(offer);
  if (sale === null) return undefined;
  const { state, paymentState, payBy: dueAt, problem: paymentProblem } = sale;
  const known = { you, other, channel, state, paymentState, dueAt, paymentProblem };
  return { ...known, priceCents: paidCents };
}

const MONEY: Record<Sale['paymentState'], Both> = {
  none: { buyer: 'You paid the seller directly.', seller: 'The buyer paid you directly.' },
  processing: { buyer: 'Your payment is on its way.', seller: 'The buyer is paying.' },
  failed: both('The payment has not worked yet.'),
  cancelling: {
    buyer: 'We are stopping the payment. If it went through, you get all of it back.',
    seller: 'We are stopping the payment.',
  },
  cancelled: { buyer: 'Nothing was charged.', seller: 'Nothing was paid.' },
  paid: {
    buyer: 'Paid. We keep the money until the sale is complete.',
    seller: 'Paid. We keep the money until the sale is complete.',
  },
  payout_pending: { buyer: 'Paid.', seller: 'Your money is on its way.' },
  paid_out: { buyer: 'Paid.', seller: 'You are paid.' },
  refund_pending: {
    buyer: 'Your money is on its way back.',
    seller: 'The buyer gets the money back.',
  },
  refunded: { buyer: 'You got your money back.', seller: 'The buyer got the money back.' },
};
export function moneyText({
  you,
  paymentState,
  state,
  isBankDisputeOpen,
}: Pick<Sale, 'you' | 'paymentState'> &
  Partial<Pick<AboutSale, 'state' | 'isBankDisputeOpen'>>): string {
  // A buyer is not told when the seller gets the money, so for them it stays "paid".
  if (state === 'completed' && paymentState === 'paid') return 'Paid.';
  if (isBankDisputeOpen && paymentState === 'payout_pending') {
    return 'Your money waits for the bank of the buyer.';
  }
  return find(MONEY, paymentState)?.[you] ?? NOT_KNOWN;
}

const ENDED: Record<NonNullable<Sale['endedBecause']>, Both> = {
  payment_failed: both('It was not paid in time.'),
  cancelled_by_buyer: { buyer: 'You cancelled it.', seller: 'The buyer cancelled it.' },
  cancelled_by_seller: { buyer: 'The seller cancelled it.', seller: 'You cancelled it.' },
  sold_at_booth: both('It was sold at the booth.'),
  not_shipped: {
    buyer: 'The seller did not send it in time.',
    seller: 'You did not send it in time.',
  },
  dispute: both('There was a problem with it.'),
  money_went_back: both('The payment was taken back.'),
};
export const endedText = ({ you, endedBecause }: Pick<AboutSale, 'you' | 'endedBecause'>) =>
  endedBecause ? (find(ENDED, endedBecause)?.[you] ?? NOT_KNOWN) : '';

const PROBLEM_WORDS: Record<Dispute['reason'], string> = {
  damaged: 'It is damaged',
  fake: 'It is a fake',
  wrong_item: 'It is another card',
  not_received: 'It never came',
  check: 'We are checking this sale',
};
/** What a buyer can say is wrong. */
export const problemWords = (reason: Dispute['reason']): string =>
  find(PROBLEM_WORDS, reason) ?? 'Something else';

type Tell = (sale: AboutSale, until: string | undefined) => State;
/** " by Tue 2:00 PM", or nothing for what has no time. */
const by = (until: string | undefined, word = 'by') => (until ? ` ${word} ${until}` : '');

/** Whom a problem waits for. */
const DISPUTED: Record<Dispute['status'], Both<Tell>> = {
  seller: {
    buyer: (_sale, until) => ({
      text: 'You reported a problem.',
      next: `The seller has${by(until, 'until')} to answer.`,
    }),
    seller: ({ dispute }, until) => ({
      text: `The buyer says: ${dispute ? problemWords(dispute.reason) : ''}.`,
      next: `Answer${by(until)}.`,
    }),
  },
  admin: {
    buyer: () => WE_LOOK,
    seller: ({ actions }) =>
      actions?.includes('contest')
        ? { text: WE_LOOK.text, next: 'You can still answer.' }
        : WE_LOOK,
  },
  return: {
    buyer: (_sale, until) => ({
      text: `Send the card back${by(until)}.`,
      next: 'Then you get your money back. Otherwise it can go to the seller.',
    }),
    seller: (_sale, until) => ({ text: `The buyer sends it back${by(until)}.` }),
  },
  returning: {
    buyer: () => ({
      text: 'On its way back.',
      next: 'You get your money back once the seller has it.',
    }),
    seller: (_sale, until) => ({
      text: 'On its way back to you.',
      next: `Look at it, and say${by(until)} when it is here.`,
    }),
  },
  // Only for a moment, until the sale itself has changed.
  closed: { buyer: () => WE_LOOK, seller: () => WE_LOOK },
};
const WE_LOOK = { text: 'We are looking at it.', next: 'You do not have to do anything.' };

const SALE: Record<Sale['state'], Both<Tell>> = {
  reserved: {
    buyer: (sale, until) => {
      if (sale.paymentState !== 'failed') return { text: moneyText(sale) };
      const problem = sale.paymentProblem ?? 'unclear';
      return find(PAY_AGAIN, problem)?.(until) ?? { text: NOT_KNOWN };
    },
    seller: (sale, until) => ({
      text: moneyText(sale),
      next: sale.paymentState === 'failed' ? `The buyer has${by(until, 'until')}.` : undefined,
    }),
  },
  sold: {
    buyer: ({ isBankDisputeOpen }, until) => ({
      text: 'Paid.',
      next: isBankDisputeOpen
        ? 'Your bank is asking for the money back, so the card may not be sent.'
        : `The seller sends it${by(until)}.`,
    }),
    // Whoever sends a card whose money the bank takes back loses both. So only the API says that it can go.
    seller: ({ isYourTurn, actions }, until) => {
      if (isYourTurn || actions?.includes('ship')) {
        return { text: 'Paid.', next: `Send it${by(until)}.` };
      }
      if (actions) {
        return {
          text: 'Do not send the card.',
          next: 'The bank of the buyer is asking for the money back.',
        };
      }
      return isYourTurn === undefined
        ? { text: 'Paid.', next: 'Look at the sale before you send the card.' }
        : { text: 'Do not send the card yet.', next: 'Look at the sale.' };
    },
  },
  shipped: {
    buyer: (_sale, until) => ({
      text: 'On its way.',
      next: `Tell us when it is here.${until ? ` Without a word it counts as delivered after ${until}.` : ''}`,
    }),
    seller: (_sale, until) => ({
      text: 'On its way.',
      next: until && `Without a word from the buyer it counts as delivered after ${until}.`,
    }),
  },
  delivered: {
    buyer: (_sale, until) => ({
      text: 'Is everything all right?',
      next: until && `You can report a problem until ${until}.`,
    }),
    seller: (_sale, until) => ({
      text: 'It arrived.',
      next: until && `You are paid after ${until}, when all is well.`,
    }),
  },
  disputed: {
    buyer: (sale, until) => disputeState(sale, until),
    seller: (sale, until) => disputeState(sale, until),
  },
  completed: {
    buyer: ({ channel, priceCents }) =>
      channel === 'booth'
        ? { text: `You bought it${priceCents === undefined ? '' : ` for ${money(priceCents)}`}.` }
        : { text: 'Complete.' },
    seller: (sale) => {
      const { channel, other, priceCents } = sale;
      if (channel === 'online') return { text: 'Complete.', next: moneyText(sale) };
      const to = other === null ? '' : ` to ${other.displayName}`;
      return { text: `Sold${to}${priceCents === undefined ? '' : ` for ${money(priceCents)}`}.` };
    },
  },
  refunded: { buyer: refundState, seller: refundState },
  cancelled: { buyer: cancelState, seller: cancelState },
};
const PAY_AGAIN: Record<
  NonNullable<SaleDetail['paymentProblem']> | 'unclear',
  (until: string | undefined) => State
> = {
  declined: (until) => ({
    text: 'Your card was refused.',
    next: `Choose another one${by(until)}.`,
  }),
  confirm: (until) => ({ text: 'Your bank wants to ask you.', next: `Do it${by(until)}.` }),
  unclear: (until) => ({ text: 'The payment has not worked yet.', next: `Try again${by(until)}.` }),
};

function disputeState(sale: AboutSale, until: string | undefined): State {
  const { dispute, you } = sale;
  // An offer does not know whom it waits for. Somebody can have three days, so it must not calm them down.
  if (!dispute) {
    return {
      text: 'There is a question about this sale.',
      next: 'Look at the sale. It can be your turn.',
    };
  }
  // Neither side learns more than that.
  if (dispute.reason === 'check') return { text: 'We are checking this sale.' };
  return find(DISPUTED, dispute.status)?.[you](sale, until) ?? { text: NOT_KNOWN };
}
function refundState(sale: AboutSale): State {
  return { text: moneyText(sale), next: endedText(sale) || undefined };
}
function cancelState(sale: AboutSale): State {
  return { text: endedText(sale) || 'It was cancelled.', next: moneyText(sale) };
}

export function saleState(sale: AboutSale, now: number): State {
  const until = sale.dueAt === null ? undefined : timeText(sale.dueAt, now);
  return find(SALE, sale.state)?.[sale.you](sale, until) ?? { text: NOT_KNOWN };
}

/** What is on its button. Undefined for something that this app cannot do yet: then there is no button. */
export function actionLabel(
  action: SaleDetail['actions'][number],
  { chargedCents, paymentProblem }: Pick<SaleDetail, 'chargedCents' | 'paymentProblem'>,
  you: Side,
): string | undefined {
  const labels: Record<typeof action, string> = {
    pay: paymentProblem === 'confirm' ? 'Go on with your bank' : `Pay ${money(chargedCents)}`,
    cancel: you === 'buyer' ? 'Cancel the purchase' : 'Cancel the sale',
    ship: 'Add the tracking number',
    correct_tracking: 'Correct the number',
    confirm_received: 'It is here',
    add_photo: 'Add a photo',
    report_problem: 'Report a problem',
    report_not_received: 'It never came',
    refund: 'Give the money back',
    take_back: 'Take the card back',
    contest: 'I do not agree',
    withdraw: 'All is well after all',
    rate: you === 'buyer' ? 'Rate the seller' : 'Rate the buyer',
  };
  return find(labels, action);
}

const ANSWERS: Record<NonNullable<Dispute['answer']>, Both> = {
  refund: { buyer: 'The seller gives the money back.', seller: 'You gave the money back.' },
  return: { buyer: 'The seller wants the card back.', seller: 'You wanted the card back.' },
  contest: { buyer: 'The seller does not agree.', seller: 'You did not agree.' },
  none: { buyer: 'The seller did not answer in time.', seller: 'You did not answer in time.' },
};
export const answerText = (answer: NonNullable<Dispute['answer']>, you: Side): string =>
  find(ANSWERS, answer)?.[you] ?? NOT_KNOWN;

const DECISIONS: Record<NonNullable<Dispute['decision']>, Both> = {
  refunded: { buyer: 'You get your money back.', seller: 'The buyer gets the money back.' },
  rejected: {
    buyer: 'The sale stands, and the seller is paid.',
    seller: 'The sale stands, and you are paid.',
  },
  withdrawn: {
    buyer: 'You said that all is well after all.',
    seller: 'The buyer said that all is well after all.',
  },
  not_returned: {
    buyer: 'You did not send the card back in time, so the seller is paid.',
    seller: 'The buyer did not send the card back in time, so you are paid.',
  },
  money_went_back: both('The payment was taken back.'),
};
export const decisionText = (decision: NonNullable<Dispute['decision']>, you: Side): string =>
  find(DECISIONS, decision)?.[you] ?? NOT_KNOWN;

type Parcel = NonNullable<SaleDetail['shipment']>;
export const CARRIERS: Record<Parcel['carrier'], string> = {
  usps: 'USPS',
  ups: 'UPS',
  fedex: 'FedEx',
};
export const carrierName = (carrier: Parcel['carrier']): string =>
  find(CARRIERS, carrier) ?? 'Another carrier';

const RECEIVED: Record<NonNullable<Parcel['deliveredBy']>, string> = {
  receiver: 'It is there.',
  deadline: 'Nobody has said anything, so it counts as delivered.',
};
export const receivedText = (deliveredBy: NonNullable<Parcel['deliveredBy']>): string =>
  find(RECEIVED, deliveredBy) ?? NOT_KNOWN;

/** A photo for a problem. */
export function evidenceText({
  status,
  problem,
}: Pick<DisputePhoto, 'status' | 'problem'>): string {
  const texts: Record<typeof status, string> = {
    waiting: 'This photo has not arrived yet. If it does not come, add it again.',
    processing: 'We are looking at this photo.',
    ready: 'This photo is there.',
    rejected: problem === null ? 'This photo did not work.' : otherText('photo', problem),
  };
  return find(texts, status) ?? NOT_KNOWN;
}

// ---- Bids ----

const BID_OVER: Record<NonNullable<Bid['endedBecause']>, string> = {
  by_bidder: 'You took it back.',
  replaced: 'Your newer bid took its place.',
  time: 'The time ran out.',
  card_corrected: 'The card was written down wrongly and is another one. Look at it and bid again.',
  suspended: 'It ended because your account was locked.',
};
/** `payments`: whether somebody can pay online. A bid that is open when that ends stays there until its time is over. */
export function bidState(
  { status, endedBecause, expiresAt, shownFrom }: Bid,
  now: number,
  payments: boolean,
): State {
  switch (status) {
    case 'open': {
      const seen = shownFrom === null ? '' : ` Others see it from ${timeText(shownFrom, now)} on.`;
      return {
        text: `Open until ${timeText(expiresAt, now)}.`,
        next: payments
          ? `When a seller says yes, your card is charged at once.${seen}`
          : 'Nobody can pay online at the moment, so no seller can say yes.',
      };
    }
    case 'accepted':
      return { text: 'A seller said yes.' };
    case 'withdrawn':
    case 'expired': {
      const reason = endedBecause ?? (status === 'expired' ? 'time' : 'by_bidder');
      return { text: find(BID_OVER, reason) ?? NOT_KNOWN };
    }
    default:
      return { text: NOT_KNOWN };
  }
}

const COPY_PROBLEMS: Record<NonNullable<BidForSeller['items'][number]['refusal']>, string> = {
  removed: 'We have taken it down, so you cannot sell it.',
  on_hold: 'Somebody has it on hold.',
  not_sold_online: 'It is not for sale online yet.',
  above_price: 'Its price is lower than this bid. Raise it first.',
};
/** Why a seller cannot take a bid for this copy. */
export const copyProblem = (
  refusal: NonNullable<BidForSeller['items'][number]['refusal']>,
): string => find(COPY_PROBLEMS, refusal) ?? NOT_KNOWN;
