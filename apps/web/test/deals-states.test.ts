import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import type { Bid, Offer, SaleDetail } from '../src/api/schema.ts';
import {
  actionLabel,
  answerText,
  bidState,
  carrierName,
  copyProblem,
  decisionText,
  endedText,
  evidenceText,
  moneyText,
  NOT_KNOWN,
  offerState,
  problemWords,
  receivedText,
  saleOfOffer,
  saleState,
  spanText,
  type State,
} from '../src/text/states.ts';
import { SENTENCES, SHOWN_SENTENCES } from './deals-sentences.ts';

type Side = Offer['you'];
const SIDES = ['buyer', 'seller'] as const;
// On the clock of this machine, as on that of a phone.
const NOW = new Date(2026, 0, 3, 14, 0).getTime();
const LATER = new Date(2026, 0, 3, 14, 47).toISOString();

const offer: Offer = {
  id: 'o',
  you: 'buyer',
  other: { handle: 'jordan_k', displayName: 'Jordan', rating: null },
  itemId: 'i',
  title: '2024-25 Panini Prizm #12 Marcus Vale (Silver) PSA 10',
  photo: null,
  photoCut: null,
  channel: 'booth',
  inCollection: false,
  amountCents: 38_000,
  currency: 'USD',
  shippingPaidBy: null,
  shippingCents: 0,
  madeBy: 'buyer',
  status: 'open',
  expiredBecause: null,
  expiresAt: LATER,
  isYourTurn: false,
  parentOfferId: null,
  bidId: null,
  hold: null,
  booth: null,
  canBeDone: false,
  sale: null,
  youGetCents: null,
  askingPriceCents: null,
  handledBy: null,
  threadId: null,
  canWrite: true,
  createdAt: LATER,
};
const hold = { id: 'h', isActive: false, expiresAt: LATER, endedBecause: null };
const online: Partial<Offer> = { channel: 'online', shippingPaidBy: 'seller', status: 'accepted' };
const payment = {
  id: 's',
  state: 'reserved' as const,
  paymentState: 'processing' as const,
  payBy: LATER,
  problem: null,
};
const parties = (you: Side) => ({
  you,
  other: { handle: 'jordan_k', displayName: 'Jordan' },
});
const sale: SaleDetail = {
  id: 's',
  ...parties('buyer'),
  item: { id: 'i', title: null, photo: null, photoCut: null },
  channel: 'online',
  state: 'sold',
  paymentState: 'paid',
  paymentProblem: null,
  dueAt: LATER,
  endedBecause: null,
  priceCents: 38_000,
  currency: 'USD',
  shippingPaidBy: 'seller',
  shippingCents: 0,
  chargedCents: 38_000,
  fees: null,
  soldAt: null,
  completedAt: null,
  show: null,
  soldBy: null,
  offerId: 'o',
  threadId: 't',
  actions: [],
  shipTo: null,
  returnTo: null,
  shipment: null,
  returnShipment: null,
  dispute: null,
  photos: [],
  isBankDisputeOpen: false,
  isAnonymous: true,
  ratings: { yours: null, theirs: null, hasOtherRated: false, until: null },
};
const dispute: NonNullable<SaleDetail['dispute']> = {
  id: 'd',
  reason: 'damaged',
  note: 'A corner is bent',
  status: 'seller',
  answer: null,
  answerNote: null,
  decision: null,
  decisionNote: null,
  openedAt: LATER,
  closedAt: null,
};
const bid: Bid = {
  id: 'b',
  cardId: 'c',
  sealedProductId: null,
  slab: { grader: 'PSA', grade: '10' },
  title: 'Marcus Vale PSA 10',
  amountCents: 38_500,
  currency: 'USD',
  isAnonymous: true,
  status: 'open',
  endedBecause: null,
  expiresAt: LATER,
  shownFrom: null,
  offerId: null,
  createdAt: LATER,
};

const say = ({ text, next = '' }: State) => `${text} ${next}`.trim();
const ofOffer = (you: Side, change: Partial<Offer>) =>
  say(offerState({ ...offer, you, ...change }, NOW));
const ofSale = (you: Side, change: Partial<SaleDetail>) =>
  say(saleState({ ...sale, ...parties(you), ...change }, NOW));
const ofBid = (change: Partial<Bid>, payments = true) =>
  say(bidState({ ...bid, ...change }, NOW, payments));

/** The type of a value that comes out of openapi.json. A new one is meant to come through here. */
const as = <T>(value: string) => value as T;

/** What the money of a sale does in each of its states. */
const paymentOf = (state: string, you: Side): SaleDetail['paymentState'] => {
  if (state === 'reserved') return 'processing';
  if (state === 'completed') return you === 'buyer' ? 'paid' : 'payout_pending';
  if (state === 'refunded') return 'refund_pending';
  return state === 'cancelled' ? 'cancelled' : 'paid';
};

/** What the app says about each value of each list, by where the list stands in the contract. */
const SAID: Record<string, (value: string, you: Side) => string> = {
  'Offer.status': (value, you) =>
    SIDES.map((madeBy) =>
      ofOffer(you, {
        status: as(value),
        madeBy,
        isYourTurn: madeBy !== you,
        hold: { ...hold, isActive: true },
      }),
    )
      .filter((text, index, all) => all.indexOf(text) === index)
      .join(' / '),
  'Offer.expiredBecause': (value, you) =>
    ofOffer(you, { status: 'expired', expiredBecause: as(value) }),
  'Offer.hold.endedBecause': (value, you) =>
    ofOffer(you, { status: 'accepted', hold: { ...hold, endedBecause: as(value) } }),
  'Offer.sale.state': (value, you) =>
    ofOffer(you, {
      ...online,
      sale: {
        ...payment,
        state: as(value),
        paymentState: paymentOf(value, you),
        payBy: value === 'reserved' ? LATER : null,
      },
    }),
  'Offer.sale.paymentState': (value, you) => moneyText({ you, paymentState: as(value) }),
  'Offer.sale.problem': (value, you) =>
    ofOffer(you, {
      ...online,
      sale: { ...payment, paymentState: 'failed', problem: as(value) },
    }),
  'SaleDetail.state': (value, you) =>
    ofSale(you, {
      state: as(value),
      paymentState: paymentOf(value, you),
      dispute,
      actions: value === 'sold' && you === 'seller' ? ['ship'] : [],
    }),
  'SaleDetail.paymentState': (value, you) => moneyText({ you, paymentState: as(value) }),
  'SaleDetail.paymentProblem': (value, you) =>
    ofSale(you, { state: 'reserved', paymentState: 'failed', paymentProblem: as(value) }),
  'SaleDetail.endedBecause': (value, you) => endedText({ you, endedBecause: as(value) }),
  'SaleDetail.actions': (value, you) => actionLabel(as(value), sale, you) ?? NOT_KNOWN,
  'Dispute.reason': (value) => problemWords(as(value)),
  'Dispute.status': (value, you) =>
    ofSale(you, { state: 'disputed', dispute: { ...dispute, status: as(value) } }),
  'Dispute.answer': (value, you) => answerText(as(value), you),
  'Dispute.decision': (value, you) => decisionText(as(value), you),
  'Shipment.carrier': (value) => carrierName(as(value)),
  'Shipment.deliveredBy': (value) => receivedText(as(value)),
  'Bid.status': (value) => ofBid({ status: as(value) }),
  'Bid.endedBecause': (value) => ofBid({ status: 'expired', endedBecause: as(value) }),
  'BidForSeller.items.refusal': (value) => copyProblem(as(value)),
  'DisputePhoto.status': (value) => evidenceText({ status: as(value), problem: null }),
};
/** The same list again, or one that is no state of anything. */
const NO_STATE = [
  /\.you$/,
  /\.(channel|shippingPaidBy|madeBy|from)$/,
  /\.slab\.grader$/,
  /\.items\.visibility$/, // a seller reads it in the inventory
];
const LIKE: Record<string, string> = {
  'Offer.sale.paymentState': 'SaleDetail.paymentState',
  'Offer.sale.problem': 'SaleDetail.paymentProblem',
  'Sale.state': 'SaleDetail.state',
  'Sale.paymentState': 'SaleDetail.paymentState',
  'Sale.endedBecause': 'SaleDetail.endedBecause',
  'Sale.dispute.reason': 'Dispute.reason',
  'Sale.dispute.status': 'Dispute.status',
};

interface Node {
  enum?: string[];
  properties?: Record<string, Node>;
  items?: Node;
  anyOf?: Node[];
}
const { schemas } = (
  JSON.parse(readFileSync(new URL('../../api/openapi.json', import.meta.url), 'utf8')) as {
    components: { schemas: Record<string, Node> };
  }
).components;
const listsOf = (node: Node | undefined, path: string): [string, string[]][] => [
  ...(node?.enum ? [[path, node.enum] as [string, string[]]] : []),
  ...Object.entries(node?.properties ?? {}).flatMap(([name, one]) =>
    listsOf(one, `${path}.${name}`),
  ),
  ...[node?.items, ...(node?.anyOf ?? [])].flatMap((one) => (one ? listsOf(one, path) : [])),
];
const LISTS = [
  'Offer',
  'Sale',
  'SaleDetail',
  'Dispute',
  'Shipment',
  'Bid',
  'BidForSeller',
  'DisputePhoto',
]
  .flatMap((name) => listsOf(schemas[name], name))
  .filter(([path]) => !NO_STATE.some((one) => one.test(path)));

test('every list of states in the document of the API is known here', () => {
  expect(LISTS.length).toBeGreaterThan(20); // or listsOf() finds nothing any more
  expect(LISTS.filter(([path]) => !((LIKE[path] ?? path) in SAID)).map(([path]) => path)).toEqual(
    [],
  );
  // And the lists that are the same have the same values.
  const valuesOf = (path: string) => LISTS.find(([one]) => one === path)?.[1];
  for (const [path, same] of Object.entries(LIKE)) expect(valuesOf(path)).toEqual(valuesOf(same));
});

/** The API tells a seller only that the payment has not worked. */
const ONLY_BUYER = ['Offer.sale.problem', 'SaleDetail.paymentProblem'];
const CASES = LISTS.flatMap(([path, values]) =>
  values.flatMap((value) =>
    SIDES.filter((you) => you === 'buyer' || !ONLY_BUYER.includes(path)).map(
      (you) => [path, value, you] as const,
    ),
  ),
);
test.each(CASES)('%s %s has a sentence for the %s', (path, value, you) => {
  const list = LIKE[path] ?? path;
  const said = SENTENCES[list]?.[value];
  const sentence = typeof said === 'string' ? said : said?.[you === 'buyer' ? 0 : 1];
  expect(sentence, `Write down what ${value} means`).toBeDefined();
  expect(SAID[list]?.(value, you)).toBe(sentence);
});

const SHOWN_CASES = CASES.filter(([path]) => path in SHOWN_SENTENCES);
test.each(SHOWN_CASES)(
  '%s %s has one for a card that is only shown, for the %s',
  (path, value, you) => {
    const said = SHOWN_SENTENCES[path]?.[value];
    const sentence = typeof said === 'string' ? said : said?.[you === 'buyer' ? 0 : 1];
    expect(sentence, `Write down what ${value} means`).toBeDefined();
    offer.inCollection = true;
    try {
      expect(SAID[path]?.(value, you)).toBe(sentence);
    } finally {
      offer.inCollection = false;
    }
  },
);

test('an offer for a card that is only shown never speaks of a booth or a seller', () => {
  expect(SHOWN_CASES.length).toBeGreaterThan(30);
  const all = Object.values(SHOWN_SENTENCES).flatMap((said) => Object.values(said).flat());
  expect(all.join(' ')).not.toMatch(/table|booth|seller|authentic|verified|guarantee|safe/i);
});

test('a card that is only shown can be done late, and nobody promises what the owner has switched off', () => {
  const over = {
    inCollection: true,
    status: 'accepted',
    hold: { ...hold, endedBecause: 'expired' },
  } as const;
  expect(ofOffer('seller', { ...over, canBeDone: true })).toBe(
    'The time ran out, and it is not held any more. If Jordan has the card, say here that it is done.',
  );
  // Who cannot write any more is not told to.
  expect(ofOffer('buyer', { ...over, canWrite: false })).toBe(
    'The time ran out, and it is not held any more.',
  );
});

test('two who cannot write to each other any more are not sent to their messages', () => {
  const held = {
    inCollection: true,
    canWrite: false,
    status: 'accepted',
    hold: { ...hold, isActive: true },
  } as const;
  expect(ofOffer('buyer', held)).toBe(
    'It is held for you until 2:47 PM. You agreed on $380. You cannot write to each other any more. You can end the hold.',
  );
  expect(ofOffer('seller', held)).toBe(
    'On hold for Jordan until 2:47 PM. You agreed on $380. You cannot write to each other any more. You can end the ' +
      'hold. When they have the card, say here that it is done.',
  );
});

test('an app that is older than the API says something that is not wrong', () => {
  for (const [path, tell] of Object.entries(SAID)) {
    for (const you of SIDES) {
      const text = `${path}: ${tell('something_new', you)}`;
      expect(text).toMatch(/: [A-Z].+$/);
      expect(text).not.toMatch(/something_new|undefined/);
    }
  }
});

test('an offer at the table, from both sides', () => {
  const theirs = { madeBy: 'seller', amountCents: 40_000 } as const;
  const until = '2:47 PM';
  expect(ofOffer('buyer', {})).toBe(
    `Offer sent: $380. They have until ${until}. Nothing is held yet.`,
  );
  expect(ofOffer('seller', { isYourTurn: true, askingPriceCents: 42_000 })).toBe(
    `Jordan offers $380. You ask $420. You have until ${until}.`,
  );
  expect(ofOffer('seller', { isYourTurn: true })).toBe(
    `Jordan offers $380. You have until ${until}.`,
  );
  expect(ofOffer('buyer', { ...theirs, isYourTurn: true })).toBe(
    `The seller asks $400. You have until ${until}.`,
  );
  expect(ofOffer('seller', theirs)).toBe(`You asked for $400. Jordan has until ${until}.`);
});

test('a hold says until when, and where to pay', () => {
  const held = { status: 'accepted', hold: { ...hold, isActive: true } } as const;
  expect(say(offerState({ ...offer, ...held }, NOW, { table: 'Booth 214' }))).toBe(
    'It is yours until 2:47 PM. Pay $380 at Booth 214 and show this page.',
  );
  // Nobody knows the table yet.
  expect(ofOffer('buyer', held)).toBe(
    'It is yours until 2:47 PM. Pay $380 at the booth of the seller and show this page.',
  );
  expect(ofOffer('seller', held)).toMatch(/^On hold for Jordan until 2:47 PM\./);
});

test('names what was really paid, and nothing when that is not known', () => {
  const bought = {
    status: 'accepted',
    hold: { ...hold, endedBecause: 'sold' },
    sale: { ...payment, state: 'completed', paymentState: 'none', payBy: null },
  } as const;
  const paid = { paidCents: 37_000 }; // they agreed on less at the table
  expect(say(offerState({ ...offer, ...bought }, NOW, paid))).toBe('You bought it for $370.');
  expect(say(offerState({ ...offer, you: 'seller', ...bought }, NOW, paid))).toBe(
    'Sold to Jordan for $370.',
  );
  expect(ofOffer('buyer', bought)).toBe('You bought it.');
  expect(ofOffer('seller', bought)).toBe('Sold to Jordan.');
});

test('who else has the card is never told to a buyer', () => {
  expect(ofOffer('buyer', { status: 'expired', expiredBecause: 'other_accepted' })).toBe(
    'The seller has agreed on something else for this card.',
  );
});

test('who said no, and who took it back', () => {
  for (const [status, madeBy, text] of [
    ['declined', 'buyer', 'They said no.'],
    ['declined', 'seller', 'You said no.'],
    ['withdrawn', 'buyer', 'You took it back.'],
    ['withdrawn', 'seller', 'They took it back.'],
  ] as const) {
    expect(ofOffer('buyer', { status, madeBy })).toBe(text);
  }
});

test('an online offer says what is charged and who pays for shipping', () => {
  const change = { channel: 'online', shippingPaidBy: 'buyer', shippingCents: 500 } as const;
  expect(ofOffer('buyer', change)).toBe(
    'Offer sent: $380 and $5 for shipping. They have until 2:47 PM. When they say yes, your card is charged $385 at once.',
  );
  expect(
    ofOffer('buyer', {
      ...change,
      shippingPaidBy: 'seller',
      shippingCents: 0,
      madeBy: 'seller',
      isYourTurn: true,
    }),
  ).toBe('The seller asks $380, shipping included. You have until 2:47 PM.');
});

test('a payment that is on its way has no time', () => {
  for (const you of SIDES) {
    expect(ofSale(you, { state: 'reserved', paymentState: 'processing' })).not.toMatch(/\d/);
  }
  expect(
    ofSale('buyer', { state: 'reserved', paymentState: 'failed', paymentProblem: 'declined' }),
  ).toBe('Your card was refused. Choose another one by 2:47 PM.');
  expect(
    ofSale('buyer', { state: 'reserved', paymentState: 'failed', paymentProblem: 'confirm' }),
  ).toBe('Your bank wants to ask you. Do it by 2:47 PM.');
});

test('a case that we look at has no time, and a check says nothing more', () => {
  for (const you of SIDES) {
    const admin = { state: 'disputed', dispute: { ...dispute, status: 'admin' } } as const;
    expect(ofSale(you, admin)).toBe('We are looking at it. You do not have to do anything.');
    for (const status of ['seller', 'admin', 'return', 'returning'] as const) {
      const check = { ...dispute, reason: 'check', status } as const;
      expect(ofSale(you, { state: 'disputed', dispute: check })).toBe('We are checking this sale.');
    }
  }
  // Three days have passed, and the seller can still say something.
  const late = { ...dispute, status: 'admin', answer: 'none' } as const;
  expect(ofSale('seller', { state: 'disputed', dispute: late, actions: ['contest'] })).toBe(
    'We are looking at it. You can still answer.',
  );
});

test('nobody sends a card whose money the bank wants back', () => {
  expect(ofSale('seller', { actions: ['ship'] })).toBe('Paid. Send it by 2:47 PM.');
  const held = { isBankDisputeOpen: true };
  expect(ofSale('seller', held)).toBe(
    'Do not send the card. The bank of the buyer is asking for the money back.',
  );
  // While the bank only asks, it can still go.
  expect(ofSale('seller', { ...held, actions: ['ship'] })).toBe('Paid. Send it by 2:47 PM.');
  expect(ofSale('buyer', held)).toBe(
    'Paid. Your bank is asking for the money back, so the card may not be sent.',
  );

  // A list does not know why, only that it is not the turn of the seller. An offer does not even know that.
  const listed = { ...payment, ...parties('seller'), channel: 'online', state: 'sold' } as const;
  const inList = { ...listed, paymentState: 'paid', dueAt: LATER } as const;
  expect(say(saleState({ ...inList, isYourTurn: false }, NOW))).toBe(
    'Do not send the card yet. Look at the sale.',
  );
  expect(say(saleState({ ...inList, isYourTurn: true }, NOW))).toBe('Paid. Send it by 2:47 PM.');
  expect(
    ofOffer('seller', { ...online, sale: { ...payment, state: 'sold', paymentState: 'paid' } }),
  ).toBe('Paid. Look at the sale before you send the card.');
});

test('money that waits for a bank is not on its way', () => {
  const complete = { state: 'completed', paymentState: 'payout_pending' } as const;
  expect(ofSale('seller', { ...complete, isBankDisputeOpen: true })).toBe(
    'Complete. Your money waits for the bank of the buyer.',
  );
});

test('nobody keeps the money of a sale that is complete', () => {
  expect(moneyText({ you: 'buyer', state: 'delivered', paymentState: 'paid' })).toBe(
    'Paid. We keep the money until the sale is complete.',
  );
  expect(moneyText({ you: 'buyer', state: 'completed', paymentState: 'paid' })).toBe('Paid.');
});

test('a buyer never reads that the payout waits', () => {
  for (const paymentState of ['paid', 'payout_pending', 'paid_out'] as const) {
    expect(ofSale('buyer', { state: 'completed', paymentState })).toBe('Complete.');
  }
  expect(ofSale('seller', { state: 'completed', paymentState: 'payout_pending' })).toBe(
    'Complete. Your money is on its way.',
  );
  expect(ofSale('seller', { state: 'completed', paymentState: 'paid_out' })).toBe(
    'Complete. You are paid.',
  );
});

test('a sale that is over says why, and where the money is', () => {
  expect(
    ofSale('buyer', {
      state: 'refunded',
      paymentState: 'refund_pending',
      endedBecause: 'not_shipped',
      dueAt: null,
    }),
  ).toBe('Your money is on its way back. The seller did not send it in time.');
  expect(
    ofSale('buyer', {
      state: 'cancelled',
      paymentState: 'cancelled',
      endedBecause: 'cancelled_by_buyer',
      dueAt: null,
    }),
  ).toBe('You cancelled it. Nothing was charged.');
  // It was paid at the last moment.
  expect(
    ofSale('buyer', {
      state: 'cancelled',
      paymentState: 'refund_pending',
      endedBecause: 'payment_failed',
      dueAt: null,
    }),
  ).toBe('It was not paid in time. Your money is on its way back.');
});

test('a sale at the table says to whom, when that is known', () => {
  const booth = {
    channel: 'booth',
    state: 'completed',
    paymentState: 'none',
    dueAt: null,
  } as const;
  expect(ofSale('buyer', booth)).toBe('You bought it for $380.');
  expect(ofSale('seller', booth)).toBe('Sold to Jordan for $380.');
  expect(ofSale('seller', { ...booth, other: null })).toBe('Sold for $380.');
});

test('the sale of an offer reads like the sale itself', () => {
  const failed = { ...payment, paymentState: 'failed', problem: 'declined' } as const;
  const from = saleOfOffer({ ...offer, ...online, sale: failed });
  expect(from && say(saleState(from, NOW))).toBe(
    'Your card was refused. Choose another one by 2:47 PM.',
  );
  expect(saleOfOffer(offer)).toBeUndefined();
});

test('an offer from online says what happened at the table, when the buyer paid there', () => {
  const paid = { ...payment, state: 'completed', paymentState: 'none', payBy: null } as const;
  expect(ofOffer('buyer', { ...online, sale: paid })).toBe('You bought it.');
  expect(ofOffer('seller', { ...online, sale: paid })).toBe('Sold to Jordan.');
});

test('a bid says until when, what a yes means, and when others see it', () => {
  expect(ofBid({})).toBe(
    'Open until 2:47 PM. When a seller says yes, your card is charged at once.',
  );
  const shownFrom = new Date(2026, 0, 3, 15, 0).toISOString();
  expect(ofBid({ shownFrom })).toBe(
    'Open until 2:47 PM. When a seller says yes, your card is charged at once. Others see it from 3:00 PM on.',
  );
});

test('nobody reads that their card will be charged while nobody can pay online', () => {
  const shownFrom = new Date(2026, 0, 3, 15, 0).toISOString();
  expect(ofBid({ shownFrom }, false)).toBe(
    'Open until 2:47 PM. Nobody can pay online at the moment, so no seller can say yes.',
  );
  const sent = { ...offer, channel: 'online', shippingPaidBy: 'seller' } as const;
  expect(say(offerState(sent, NOW, { isStuck: true }))).toBe(
    'Offer sent: $380, shipping included. They have until 2:47 PM.',
  );
});

test('a length of time in words', () => {
  expect([30, 60, 90, 120, 150, 2_880, 3_000, 4_320, 20_160].map(spanText)).toEqual([
    '30 minutes',
    '60 minutes',
    '90 minutes',
    '2 hours',
    '150 minutes',
    '48 hours',
    '50 hours',
    '3 days',
    '14 days',
  ]);
  expect(spanText(undefined)).toBe('a short time');
});
