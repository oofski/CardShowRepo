import { createHmac, randomInt } from 'node:crypto';

import type { PaidPlan } from '@app/domain';

import {
  InvalidSignatureError,
  PaymentsOffError,
  ProviderRefusedError,
  ProviderUnavailableError,
} from '../errors.ts';
import type {
  Chargeback,
  Checkout,
  CheckoutRequest,
  Payment,
  PaymentProvider,
  ProviderEvent,
  ProviderSubscription,
  Refund,
  SavedCard,
  SellerAccountState,
  Transfer,
} from '../payments.ts';
import { STRIPE_EVENTS } from '../stripe-events.ts';

/**
 * What a card does when it is charged. needsBuyer: the bank wants to ask the buyer, so it only works with
 * finishAsBuyer(). pending: nobody knows until bankAnswers().
 */
export type FakeCard = 'works' | 'declined' | 'needsBuyer' | 'pending';

/** Cards that anyone can use without saving them, as at Stripe. The first three are real names there. */
const TEST_CARDS = {
  works: 'pm_card_visa',
  declined: 'pm_card_chargeCustomerFail',
  needsBuyer: 'pm_card_authenticationRequired',
  pending: 'pm_card_fakePending',
} as const satisfies Record<FakeCard, string>;

/** Everything that is a request. readEvent() works without one. */
export type FakeRequest = Exclude<keyof PaymentProvider, 'readEvent' | 'isOn' | 'canAsk'>;

/**
 * not_sent: nothing happens. answer_lost: it happens, and the caller does not hear of it. Both throw the same
 * ProviderUnavailableError. With a promise it happens, and the answer only comes when the promise is done, so
 * that a test can make an answer old.
 */
export type FakeTrouble = 'not_sent' | 'answer_lost' | Promise<unknown>;

/** What a webhook brings. */
export interface SignedEvent {
  body: Buffer;
  signature: string;
}

/** In cents. What the buyers paid is always the sum of all the others. */
export interface FakeMoney {
  /** By customer: paid, minus what came back. A plan counts too. */
  buyers: Record<string, number>;
  /** By account: received, minus what was taken back. */
  sellers: Record<string, number>;
  /** Left with us, before the fees of Stripe. The fake does not take any. */
  us: number;
  /** Taken from us for open chargebacks, until the bank decides. */
  disputed: number;
}

export interface FakePayments {
  provider: PaymentProvider;
  /**
   * A run with the same seed and the same calls is the same, also with slow answers. That ends where the calls
   * wait for something else, such as a database. It is part of each reference.
   */
  seed: number;
  /** The numbers behind `chance`, from 0 to 1. A random test takes its own from here too. */
  random: () => number;

  // Payments switched off, as the provider says it

  isOn: boolean;
  /** false = no key. */
  canAsk: boolean;

  // Trouble

  /** Like a server that cannot be reached at all. */
  isDown: boolean;
  /** How often requests and answers get lost (0 to 1), and how long each way takes at most. */
  chance: { notSent: number; answerLost: number; slowMs: number };
  /** For the next request of this kind that has no trouble planned yet. */
  disturbNext: (request: FakeRequest, trouble: FakeTrouble) => void;
  /** Stripe forgets keys after 24 hours. The same request then counts again. */
  forgetKeys: () => void;
  /** The answer of findProblems(). */
  problems: string[];

  // Buyers

  testCards: Readonly<Record<FakeCard, string>>;
  /** What the app does with the secret of startSavingCard(). Gives the reference of the card. */
  addCard: (customerRef: string, card?: FakeCard) => string;
  /** The buyer pays on their phone, with any card. Does nothing when the payment is over or pending. */
  finishAsBuyer: (paymentRef: string, card?: FakeCard) => Promise<void>;
  /** Ends a payment that is pending. */
  bankAnswers: (paymentRef: string, answer: 'works' | 'declined') => void;

  // Money that goes back

  /** New refunds stay pending, as they also do while our balance is too low. */
  areRefundsPending: boolean;
  /** A refund that was done can still fail. */
  finishRefund: (refundRef: string, status: 'done' | 'failed') => void;
  /**
   * Someone does it in the Dashboard. Without an amount it is all of it. After a part findRefund() still finds
   * nothing, and refund() gives back the rest.
   */
  refundByHand: (paymentRef: string, amountCents?: number) => string;
  /** One that is not refundable takes the money from us at once. */
  openChargeback: (
    paymentRef: string,
    values?: Partial<Omit<Chargeback, 'ref' | 'paymentRef'>>,
  ) => string;
  changeChargeback: (
    ref: string,
    change: Partial<Pick<Chargeback, 'status' | 'isKnown' | 'isRefundable'>>,
  ) => void;

  // Sellers and balances

  changeSeller: (accountRef: string, state: SellerAccountState) => void;
  /** For good. */
  closeSeller: (accountRef: string) => void;
  /** Pays the balance of 'us' or of a seller to their bank. After that it is too low for everything. */
  emptyBalance: (owner: string) => void;
  /** Brings it back. */
  refillBalance: (owner: string) => void;

  // Plans. Nothing expires or renews by itself.

  /** The seller pays on the page. undefined = the page is not open any more. */
  payCheckout: (checkoutRef: string) => Promise<string | undefined>;
  /** The time of the page is over. */
  expireCheckout: (checkoutRef: string) => void;
  /** Made by hand in the Dashboard, so it has no row of ours. */
  addSubscription: (subscription: {
    customerRef: string;
    plan: PaidPlan;
    priceCents: number;
  }) => string;
  /**
   * What someone does in the portal or in the Dashboard. It moves no money: a new price counts from the next
   * period on, and nobody pays the difference for the rest of this one.
   */
  changeSubscription: (
    subscriptionRef: string,
    change: Partial<Pick<ProviderSubscription, 'plan' | 'endsAt'>> & {
      status?: Exclude<ProviderSubscription['status'], 'ended'>;
      priceCents?: number;
    },
  ) => void;
  /** The paid month is over: it ends when it was cancelled, and otherwise it renews. */
  endPeriod: (subscriptionRef: string, card?: 'works' | 'declined') => void;
  /** Stripe tries a renewal that failed again, and it works. */
  retryRenewal: (subscriptionRef: string) => void;

  // For the test to look at

  money: () => FakeMoney;
  /** All payments, those of plans too, the oldest first. */
  payments: () => Payment[];
  /** What happened since the last time, the oldest first. The test decides what arrives, and how often. */
  takeEvents: () => SignedEvent[];
  signEvent: (body: string) => SignedEvent;
}

interface PaymentRecord {
  ref: string;
  customerRef: string;
  saleId: string | null;
  amountCents: number;
  status: Payment['status'];
  chargeRef: string | null;
  /** Pending refunds count, or the same money could be promised twice. */
  refundedCents: number;
  /** Sent to sellers and not taken back. */
  sentCents: number;
}
interface CardRecord {
  customerRef: string;
  card: FakeCard;
  shown: SavedCard;
}
interface RefundRecord extends Refund {
  amountCents: number;
  createdAt: Date;
}
interface TransferRecord extends Transfer {
  saleId: string;
  accountRef: string;
  payment: PaymentRecord;
}
interface ChargebackRecord extends Chargeback {
  createdAt: Date;
  /** Who has the money now. */
  holder: string;
}
interface CheckoutRecord extends CheckoutRequest {
  ref: string;
  state: Checkout['state'];
}
interface SubscriptionRecord extends ProviderSubscription {
  customerRef: string;
  priceCents: number;
}

const SECRET = 'whsec_fake';
const DAY = 24 * 60 * 60_000;
const MONTH = 30 * DAY;
const US = 'us';
const DISPUTED = 'disputed';

/** The same list as for Stripe. It says nothing about others, such as v1.customer.created. */
const EVENTS = new Map<string, ProviderEvent['about']>(Object.entries(STRIPE_EVENTS));

function unavailable(message: string): ProviderUnavailableError {
  return new ProviderUnavailableError('The fake', new Error(message));
}

/** For some refusals we do not know the word of Stripe. Those have no code here, only its type of error. */
function refused(code = 'invalid_request_error'): ProviderRefusedError {
  return new ProviderRefusedError('The fake', code);
}

function find<T>(records: Map<string, T>, ref: string): T {
  const record = records.get(ref);
  if (record === undefined) throw refused('resource_missing');
  return record;
}

function checkCents(cents: number): void {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw refused('parameter_invalid_integer');
}

/** Gives or throws later, and as often as needed, what the work has given or thrown now. */
function carryOut<T>(work: () => T): () => T {
  try {
    const value = work();
    return () => value;
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

/** The newest first, as in the lists of Stripe. */
function newest<T>(records: Map<string, T>, fits: (record: T) => boolean): T[] {
  return [...records.values()].filter(fits).toReversed();
}

/**
 * A payment provider in memory that behaves like Stripe. The test plays the buyers, the banks and the people
 * in the Dashboard. The checks in payment-contract.ts run against both, so they show where the two differ.
 *
 * It does not stop what Stripe may not stop either, such as a transfer of a charge that was refunded. The
 * mistake then shows in money().
 */
export function createFakePayments({
  seed = randomInt(1, 2 ** 31 - 1),
  isOn = true,
  canAsk = true,
} = {}): FakePayments {
  // Others, such as 0, would give the same number for ever.
  if (!Number.isInteger(seed) || seed < 1 || seed > 2 ** 31 - 2) {
    throw new Error('The seed has to be from 1 to 2147483646');
  }
  const customers = new Set<string>();
  const cards = new Map<string, CardRecord>();
  const payments = new Map<string, PaymentRecord>();
  const refunds = new Map<string, RefundRecord>();
  const accounts = new Map<string, SellerAccountState & { isClosed: boolean }>();
  const transfers = new Map<string, TransferRecord>();
  const chargebacks = new Map<string, ChargebackRecord>();
  const checkouts = new Map<string, CheckoutRecord>();
  const subscriptions = new Map<string, SubscriptionRecord>();
  const answers = new Map<string, { request: string; answer: () => unknown }>();
  const troubles = new Map<FakeRequest, FakeTrouble[]>();
  let events: SignedEvent[] = [];

  let count = 0;
  const newRef = (kind: string) => `${kind}_${seed.toString(36)}_${(count += 1)}`;
  let state = seed;
  const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;

  // Money only ever moves from one place to another, so none can appear or disappear.
  const balances = new Map<string, number>();
  const balanceOf = (place: string) => balances.get(place) ?? 0;
  const bankOf = (owner: string) => `bank of ${owner}`;
  function move(from: string, to: string, cents: number): void {
    balances.set(from, balanceOf(from) - cents);
    balances.set(to, balanceOf(to) + cents);
  }

  const signEvent = (body: string): SignedEvent => ({
    body: Buffer.from(body),
    signature: createHmac('sha256', SECRET).update(body).digest('hex'),
  });
  function emit(type: string, ref: string): void {
    events.push(signEvent(JSON.stringify({ id: newRef('evt'), type, ref })));
  }

  /** What is on its way. Timers do not always fire in the same order, so the seed decides what is next. */
  const underway: { arrivesAt: number; arrive: () => void }[] = [];
  let clock = 0;
  async function sleepAWhile(): Promise<void> {
    if (fake.chance.slowMs === 0) return;
    const ms = random() * fake.chance.slowMs;
    await new Promise<void>((arrive) => {
      underway.push({ arrivesAt: clock + ms, arrive });
      setTimeout(() => {
        const next = underway.sort((a, b) => a.arrivesAt - b.arrivesAt).shift();
        if (next === undefined) return; // cannot be: there is a timer for each of them
        clock = next.arrivesAt;
        next.arrive();
      }, ms);
    });
  }
  /**
   * The work is one step, so two requests at the same moment never see each other half done. Without slowMs it
   * is done before the function returns its promise.
   */
  async function ask<T>(request: FakeRequest, work: () => T): Promise<T> {
    if (!fake.canAsk) throw new PaymentsOffError();
    const trouble = troubles.get(request)?.shift();
    const { notSent, answerLost, slowMs } = fake.chance;
    const [isNotSent, isAnswerLost] = [random() < notSent, random() < answerLost];
    if (slowMs > 0) await sleepAWhile();
    if (fake.isDown || isNotSent || trouble === 'not_sent') throw unavailable('it was not sent');
    const answer = carryOut(work);
    await sleepAWhile();
    if (trouble instanceof Promise) await trouble;
    if (isAnswerLost || trouble === 'answer_lost') throw unavailable('the answer was lost');
    return answer();
  }

  /** The second request with a key gets the first answer again, although everything can have changed. */
  function once<T>(key: string, request: readonly unknown[], work: () => T): T {
    const text = JSON.stringify(request);
    const first = answers.get(key) ?? { request: text, answer: carryOut(work) };
    answers.set(key, first);
    if (first.request !== text) throw unavailable('the key belongs to another request');
    return first.answer() as T; // the request begins with its function, so the type is the same
  }

  const viewPayment = (payment: PaymentRecord): Payment => ({
    ref: payment.ref,
    saleId: payment.saleId,
    amountCents: payment.amountCents,
    paidCents: payment.chargeRef === null ? 0 : payment.amountCents,
    refundedCents: payment.refundedCents,
    chargeRef: payment.chargeRef,
    status: payment.status,
    clientSecret: canStillBePaid(payment) ? `${payment.ref}_secret` : null,
  });
  const viewRefund = ({ ref, paymentRef, status }: RefundRecord): Refund => ({
    ref,
    paymentRef,
    status,
  });
  const viewTransfer = ({ ref, amountCents, takenBackCents }: TransferRecord): Transfer => ({
    ref,
    amountCents,
    takenBackCents,
  });
  const viewChargeback = (chargeback: ChargebackRecord): Chargeback => ({
    ref: chargeback.ref,
    paymentRef: chargeback.paymentRef,
    status: chargeback.status,
    isKnown: chargeback.isKnown,
    isRefundable: chargeback.isRefundable,
    amountCents: chargeback.amountCents,
    reason: chargeback.reason,
    respondBy: chargeback.respondBy,
  });
  const viewCheckout = (checkout: CheckoutRecord): Checkout => ({
    checkoutRef: checkout.ref,
    state: checkout.state,
    url: checkout.state === 'open' ? `https://checkout.example.com/${checkout.ref}` : null,
  });
  const viewSubscription = (subscription: SubscriptionRecord): ProviderSubscription => ({
    ref: subscription.ref,
    subscriptionId: subscription.subscriptionId,
    plan: subscription.plan,
    status: subscription.status,
    periodEndsAt: subscription.periodEndsAt,
    endsAt: subscription.endsAt,
    isPaid: subscription.isPaid,
  });

  function addPayment(payment: Pick<PaymentRecord, 'customerRef' | 'saleId' | 'amountCents'>) {
    const ref = newRef('pi');
    const nothing = { chargeRef: null, refundedCents: 0, sentCents: 0 };
    const record: PaymentRecord = { ...payment, ref, status: 'unconfirmed', ...nothing };
    payments.set(ref, record);
    return record;
  }

  function succeed(payment: PaymentRecord): void {
    payment.status = 'paid';
    payment.chargeRef = newRef('ch');
    move(payment.customerRef, US, payment.amountCents);
    emit('v1.payment_intent.succeeded', payment.ref);
  }

  function fail(payment: PaymentRecord, status: 'declined' | 'confirm'): void {
    payment.status = status;
    emit('v1.payment_intent.payment_failed', payment.ref);
  }

  /** Stripe refuses a try on a payment that is over or pending, and says how it stands. */
  const canStillBePaid = ({ status }: PaymentRecord) =>
    status === 'unconfirmed' || status === 'declined' || status === 'confirm';

  function charge(payment: PaymentRecord, card: FakeCard, isBuyerThere: boolean): void {
    if (!canStillBePaid(payment)) return;
    if (card === 'works' || (card === 'needsBuyer' && isBuyerThere)) succeed(payment);
    else if (card === 'pending') {
      payment.status = 'pending';
      emit('v1.payment_intent.processing', payment.ref);
    } else fail(payment, card === 'declined' ? 'declined' : 'confirm');
  }

  /** undefined = this customer does not have it, or not any more. */
  function cardOf(customerRef: string, cardRef: string): FakeCard | undefined {
    const saved = cards.get(cardRef);
    if (saved?.customerRef === customerRef) return saved.card;
    return (['works', 'declined', 'needsBuyer', 'pending'] as const).find(
      (card) => TEST_CARDS[card] === cardRef,
    );
  }

  function addRefund(payment: PaymentRecord, amountCents: number): RefundRecord {
    if (payment.chargeRef === null) throw refused();
    const left = payment.amountCents - payment.refundedCents;
    if (left === 0) throw refused('charge_already_refunded');
    checkCents(amountCents);
    if (amountCents > left) throw refused();
    const cases = newest(chargebacks, ({ paymentRef }) => paymentRef === payment.ref);
    if (cases.some((one) => one.status === 'lost' || one.holder === DISPUTED)) {
      throw refused('charge_disputed');
    }
    const refund: RefundRecord = {
      ref: newRef('re'),
      paymentRef: payment.ref,
      status: 'pending',
      amountCents,
      createdAt: new Date(),
    };
    refunds.set(refund.ref, refund);
    payment.refundedCents += amountCents;
    emit('v1.refund.created', refund.ref);
    if (!fake.areRefundsPending && balanceOf(US) >= amountCents) endRefund(refund, 'done');
    // The buyer has what they asked their bank for.
    for (const one of cases) {
      if (one.status === 'open' && amountCents === left) changeChargeback(one, { status: 'won' });
    }
    return refund;
  }

  function endRefund(refund: RefundRecord, status: 'done' | 'failed'): void {
    if (refund.status === status || refund.status === 'failed') throw new Error('It is over');
    const payment = find(payments, refund.paymentRef);
    if (status === 'done') {
      if (balanceOf(US) < refund.amountCents) throw new Error('Our balance is too low for it');
      move(US, payment.customerRef, refund.amountCents);
    } else {
      if (refund.status === 'done') move(payment.customerRef, US, refund.amountCents);
      payment.refundedCents -= refund.amountCents;
    }
    refund.status = status;
    emit(status === 'done' ? 'v1.refund.updated' : 'v1.refund.failed', refund.ref);
  }

  function changeChargeback(
    chargeback: ChargebackRecord,
    change: Partial<Chargeback>,
    event = 'updated',
  ): void {
    Object.assign(chargeback, change);
    const { ref, paymentRef, status, isRefundable, holder, amountCents } = chargeback;
    const buyer = find(payments, paymentRef ?? '').customerRef;
    const isTaken = status === 'open' && !isRefundable;
    chargeback.holder = status === 'lost' ? buyer : isTaken ? DISPUTED : US;
    if (chargeback.holder !== holder) move(holder, chargeback.holder, amountCents);
    if (chargeback.holder === DISPUTED) {
      // Stripe calls it charge_for_pending_refund_disputed. The buyer would get the money twice.
      const waits = (refund: RefundRecord) =>
        refund.paymentRef === paymentRef && refund.status === 'pending';
      for (const refund of newest(refunds, waits)) endRefund(refund, 'failed');
    }
    emit(`v1.charge.dispute.${status === 'open' ? event : 'closed'}`, ref);
  }

  function expire(checkout: CheckoutRecord): void {
    checkout.state = 'expired';
    emit('v1.checkout.session.expired', checkout.ref);
  }

  function addSubscription(
    values: Pick<SubscriptionRecord, 'customerRef' | 'subscriptionId' | 'plan' | 'priceCents'>,
  ): string {
    const subscription: SubscriptionRecord = {
      ...values,
      ref: newRef('sub'),
      status: 'active',
      periodEndsAt: new Date(Date.now() + MONTH),
      endsAt: null,
      isPaid: false,
    };
    subscriptions.set(subscription.ref, subscription);
    payPlan(subscription);
    emit('v1.customer.subscription.created', subscription.ref);
    return subscription.ref;
  }

  function payPlan(subscription: SubscriptionRecord): void {
    const { customerRef, priceCents: amountCents } = subscription;
    succeed(addPayment({ customerRef, saleId: null, amountCents }));
    subscription.isPaid = true;
  }

  function endSubscription(subscription: SubscriptionRecord): void {
    subscription.status = 'ended';
    emit('v1.customer.subscription.deleted', subscription.ref);
  }

  function findRunning(subscriptionRef: string): SubscriptionRecord {
    const subscription = find(subscriptions, subscriptionRef);
    if (subscription.status === 'ended') throw new Error('The subscription is over');
    return subscription;
  }

  const provider: PaymentProvider = {
    get isOn() {
      return fake.isOn;
    },
    get canAsk() {
      return fake.canAsk;
    },

    // With other words it makes a second account, as the adapter does. A key of the seller alone would refuse
    // everything after such a change.
    createSellerAccount: ({ sellerId, email, handle, version = 0 }) =>
      ask('createSellerAccount', () =>
        once(`seller:${sellerId} ${email} ${handle} ${version}`, ['createSellerAccount'], () => {
          const accountRef = newRef('acct');
          accounts.set(accountRef, { enabled: false, need: 'details', isClosed: false });
          return { accountRef };
        }),
      ),
    createSellerLink: ({ accountRef, page }) =>
      ask('createSellerLink', () => {
        if (find(accounts, accountRef).isClosed) throw refused();
        return { url: `https://connect.example.com/${page}/${newRef('link')}` };
      }),
    readSellerAccount: (accountRef) =>
      ask('readSellerAccount', () => {
        const { enabled, need } = find(accounts, accountRef);
        return { enabled, need };
      }),

    createCustomer: ({ userId }) =>
      ask('createCustomer', () =>
        once(`customer:${userId}`, ['createCustomer'], () => ({ customerRef: addCustomer() })),
      ),
    startSavingCard: (customerRef) =>
      ask('startSavingCard', () => {
        checkCustomer(customerRef);
        return { clientSecret: `${newRef('seti')}_secret` };
      }),
    listCards: (customerRef) =>
      ask('listCards', () => {
        checkCustomer(customerRef);
        return newest(cards, (one) => one.customerRef === customerRef).map((one) => one.shown);
      }),
    removeCard: ({ customerRef, cardRef }) =>
      ask(
        'removeCard',
        () => cards.get(cardRef)?.customerRef === customerRef && cards.delete(cardRef),
      ),

    createPayment: ({ key, saleId, customerRef, amountCents }) =>
      ask('createPayment', () =>
        once(key, ['createPayment', saleId, customerRef, amountCents], () => {
          checkCustomer(customerRef);
          checkCents(amountCents);
          if (amountCents < 50) throw refused('amount_too_small');
          if (amountCents > 99_999_999) throw refused('amount_too_large');
          return { paymentRef: addPayment({ customerRef, saleId, amountCents }).ref };
        }),
      ),
    confirmPayment: ({ key, paymentRef, cardRef }) =>
      ask('confirmPayment', () =>
        once(key, ['confirmPayment', paymentRef, cardRef], () => {
          const payment = find(payments, paymentRef);
          const card = cardOf(payment.customerRef, cardRef);
          if (card !== undefined) charge(payment, card, false);
          // Stripe does not try it, so no event comes. The adapter makes a note for readPayment().
          else if (payment.status === 'unconfirmed') payment.status = 'declined';
          return viewPayment(payment);
        }),
      ),
    readPayment: (paymentRef) => ask('readPayment', () => viewPayment(find(payments, paymentRef))),
    cancelPayment: (paymentRef) =>
      ask('cancelPayment', () => {
        const payment = find(payments, paymentRef);
        if (canStillBePaid(payment)) {
          payment.status = 'cancelled';
          emit('v1.payment_intent.canceled', paymentRef);
        }
        return viewPayment(payment);
      }),
    findRefund: (paymentRef) =>
      ask('findRefund', () => {
        // The same rule as toWholeRefund() for Stripe: a part that someone gave back by hand only counts
        // together with the rest.
        const all = newest(refunds, (one) => one.paymentRef === paymentRef);
        const working = all.filter((refund) => refund.status !== 'failed');
        const amountCents = payments.get(paymentRef)?.amountCents ?? 0;
        const left = working.reduce((rest, refund) => rest - refund.amountCents, amountCents);
        const found =
          left > 0
            ? all.find((refund) => refund.status === 'failed' && refund.amountCents >= left)
            : (working.find((refund) => refund.status === 'pending') ?? working[0]);
        return found && viewRefund(found);
      }),
    refund: ({ key, paymentRef }) =>
      ask('refund', () =>
        once(key, ['refund', paymentRef], () => {
          const payment = find(payments, paymentRef);
          return viewRefund(addRefund(payment, payment.amountCents - payment.refundedCents));
        }),
      ),

    readRefund: (ref) =>
      ask('readRefund', () => {
        const refund = refunds.get(ref);
        return refund && viewRefund(refund);
      }),

    findTransfer: (saleId) =>
      ask('findTransfer', () => {
        const [transfer] = newest(transfers, (one) => one.saleId === saleId);
        return transfer && viewTransfer(transfer);
      }),
    transfer: ({ key, saleId, accountRef, chargeRef, amountCents }) =>
      ask('transfer', () =>
        once(key, ['transfer', saleId, accountRef, chargeRef, amountCents], () => {
          const [payment] = newest(payments, (one) => one.chargeRef === chargeRef);
          if (payment === undefined) throw refused('resource_missing');
          checkCents(amountCents);
          if (!find(accounts, accountRef).enabled) throw refused('transfers_not_allowed');
          if (payment.sentCents + amountCents > payment.amountCents) throw refused();
          if (balanceOf(US) < amountCents) throw refused('balance_insufficient');
          const ref = newRef('tr');
          const transfer = { ref, saleId, accountRef, payment, amountCents, takenBackCents: 0 };
          transfers.set(ref, transfer);
          payment.sentCents += amountCents;
          move(US, accountRef, amountCents);
          emit('v1.transfer.created', ref);
          return viewTransfer(transfer);
        }),
      ),
    reverse: ({ key, transferRef }) =>
      ask('reverse', () =>
        once(key, ['reverse', transferRef], () => {
          const transfer = find(transfers, transferRef);
          const { payment, accountRef, amountCents, takenBackCents } = transfer;
          if (takenBackCents === amountCents) throw refused();
          if (balanceOf(accountRef) < amountCents) throw refused('balance_insufficient');
          transfer.takenBackCents = amountCents;
          payment.sentCents -= amountCents;
          move(accountRef, US, amountCents);
          emit('v1.transfer.reversed', transferRef);
          return { reversalRef: newRef('trr') };
        }),
      ),

    readChargeback: (ref) => ask('readChargeback', () => viewChargeback(find(chargebacks, ref))),
    listChargebacks: (since) =>
      ask('listChargebacks', () =>
        newest(chargebacks, ({ createdAt }) => createdAt >= since).map(viewChargeback),
      ),
    listRefunds: (since) =>
      ask('listRefunds', () =>
        newest(refunds, ({ createdAt }) => createdAt >= since).map(viewRefund),
      ),

    createBillingCustomer: ({ sellerId, email }) =>
      ask('createBillingCustomer', () =>
        once(`billing:${sellerId} ${email}`, ['createBillingCustomer'], () => ({
          customerRef: addCustomer(),
        })),
      ),
    openCheckout: (request) =>
      ask('openCheckout', () => {
        const { subscriptionId, customerRef, plan, priceCents, expiresAt } = request;
        const ref = once(
          `checkout:${subscriptionId}`,
          ['openCheckout', customerRef, plan, priceCents, expiresAt],
          () => {
            checkCustomer(customerRef);
            checkCents(priceCents);
            const minutes = (expiresAt.getTime() - Date.now()) / 60_000;
            if (minutes < 30 || minutes > 24 * 60) throw refused();
            const checkout = { ...request, ref: newRef('cs'), state: 'open' as const };
            checkouts.set(checkout.ref, checkout);
            return checkout.ref;
          },
        );
        return viewCheckout(find(checkouts, ref)); // as it is now, unlike other repeated answers
      }),
    closeCheckout: (checkoutRef) =>
      ask('closeCheckout', () => {
        const checkout = find(checkouts, checkoutRef);
        if (checkout.state === 'open') expire(checkout);
        return checkout.state === 'complete' ? 'complete' : 'expired';
      }),
    openPortal: (customerRef) =>
      ask('openPortal', () => {
        checkCustomer(customerRef);
        return { url: `https://billing.example.com/${newRef('bps')}` };
      }),
    readSubscriptions: (customerRef) =>
      ask('readSubscriptions', () => {
        checkCustomer(customerRef);
        return newest(subscriptions, (one) => one.customerRef === customerRef).map(
          viewSubscription,
        );
      }),
    cancelSubscription: ({ subscriptionRef, when }) =>
      ask('cancelSubscription', () => {
        const subscription = find(subscriptions, subscriptionRef);
        if (subscription.status === 'ended') return; // perhaps by our own request, and its answer was lost
        if (when === 'now') {
          subscription.endsAt = new Date();
          endSubscription(subscription);
        } else fake.changeSubscription(subscriptionRef, { endsAt: subscription.periodEndsAt });
      }),

    readEvent(rawBody, signature) {
      if (!fake.canAsk) throw new PaymentsOffError();
      const body = Buffer.from(rawBody).toString();
      if (signature !== signEvent(body).signature) throw new InvalidSignatureError();
      const { id, type, ref } = JSON.parse(body) as Omit<ProviderEvent, 'about'>; // signed by us
      const about = EVENTS.get(type);
      return about === undefined ? null : { id, type, about, ref };
    },
    findProblems: () => ask('findProblems', () => [...fake.problems]),
  };

  function addCustomer(): string {
    const customerRef = newRef('cus');
    customers.add(customerRef);
    emit('v1.customer.created', customerRef);
    return customerRef;
  }
  function checkCustomer(customerRef: string): void {
    if (!customers.has(customerRef)) throw refused('resource_missing');
  }

  const fake: FakePayments = {
    provider,
    seed,
    random,

    isOn,
    canAsk,

    isDown: false,
    chance: { notSent: 0, answerLost: 0, slowMs: 0 },
    disturbNext: (request, trouble) =>
      void troubles.set(request, [...(troubles.get(request) ?? []), trouble]),
    forgetKeys: () => answers.clear(),
    problems: [],

    testCards: TEST_CARDS,
    addCard(customerRef, card = 'works') {
      checkCustomer(customerRef);
      const ref = newRef('pm');
      const shown = { ref, brand: 'visa', last4: '4242', expMonth: 12, expYear: 2099 };
      cards.set(ref, { customerRef, card, shown });
      return ref;
    },
    async finishAsBuyer(paymentRef, card = 'works') {
      await sleepAWhile();
      charge(find(payments, paymentRef), card, true);
    },
    bankAnswers(paymentRef, bankAnswer) {
      const payment = find(payments, paymentRef);
      if (payment.status !== 'pending') throw new Error('The bank has nothing to answer');
      if (bankAnswer === 'works') succeed(payment);
      else fail(payment, 'declined');
    },

    areRefundsPending: false,
    finishRefund: (refundRef, status) => endRefund(find(refunds, refundRef), status),
    refundByHand(paymentRef, amountCents) {
      const payment = find(payments, paymentRef);
      const all = payment.amountCents - payment.refundedCents;
      return addRefund(payment, amountCents ?? all).ref;
    },
    openChargeback(paymentRef, values) {
      const { chargeRef, amountCents } = find(payments, paymentRef);
      if (chargeRef === null) throw new Error('Nothing was charged');
      const chargeback: ChargebackRecord = {
        ref: newRef('du'),
        paymentRef,
        status: 'open',
        isKnown: true,
        isRefundable: false,
        amountCents,
        reason: 'fraudulent',
        respondBy: new Date(Date.now() + 14 * DAY),
        createdAt: new Date(),
        holder: US,
      };
      chargebacks.set(chargeback.ref, chargeback);
      changeChargeback(chargeback, values ?? {}, 'created');
      return chargeback.ref;
    },
    changeChargeback: (ref, change) => changeChargeback(find(chargebacks, ref), change),

    changeSeller(accountRef, { enabled, need }) {
      const account = find(accounts, accountRef);
      if (account.isClosed) throw new Error('The account is closed for good');
      Object.assign(account, { enabled, need });
      emit('v2.core.account[configuration.recipient].capability_status_updated', accountRef);
    },
    closeSeller(accountRef) {
      const closed = { enabled: false, need: 'support', isClosed: true };
      Object.assign(find(accounts, accountRef), closed);
      emit('v2.core.account.closed', accountRef);
    },
    emptyBalance: (owner) => move(owner, bankOf(owner), Math.max(balanceOf(owner), 0)),
    refillBalance: (owner) => move(bankOf(owner), owner, balanceOf(bankOf(owner))),

    async payCheckout(checkoutRef) {
      await sleepAWhile();
      const checkout = find(checkouts, checkoutRef);
      if (checkout.state !== 'open') return undefined;
      checkout.state = 'complete';
      const { customerRef, subscriptionId, plan, priceCents } = checkout;
      const subscriptionRef = addSubscription({ customerRef, subscriptionId, plan, priceCents });
      emit('v1.checkout.session.completed', checkoutRef);
      return subscriptionRef;
    },
    expireCheckout(checkoutRef) {
      const checkout = find(checkouts, checkoutRef);
      if (checkout.state !== 'open') throw new Error('The page is not open any more');
      expire(checkout);
    },
    addSubscription(subscription) {
      checkCustomer(subscription.customerRef);
      return addSubscription({ ...subscription, subscriptionId: null });
    },
    changeSubscription(subscriptionRef, change) {
      Object.assign(findRunning(subscriptionRef), change);
      emit('v1.customer.subscription.updated', subscriptionRef);
    },
    endPeriod(subscriptionRef, card = 'works') {
      const subscription = findRunning(subscriptionRef);
      if (subscription.endsAt !== null) return endSubscription(subscription);
      // The next period begins with or without the money.
      subscription.periodEndsAt = new Date(subscription.periodEndsAt.getTime() + MONTH);
      subscription.isPaid = false;
      if (card === 'works') payPlan(subscription);
      const status = card === 'works' ? 'active' : 'past_due';
      fake.changeSubscription(subscriptionRef, { status });
    },
    retryRenewal(subscriptionRef) {
      const subscription = findRunning(subscriptionRef);
      if (subscription.status !== 'past_due') throw new Error('Nothing is left to pay');
      payPlan(subscription);
      fake.changeSubscription(subscriptionRef, { status: 'active' });
    },

    money: () => ({
      // Minus zero would not be the zero that a test expects.
      buyers: Object.fromEntries([...customers].map((ref) => [ref, 0 - balanceOf(ref)])),
      sellers: Object.fromEntries(
        [...accounts.keys()].map((ref) => [ref, balanceOf(ref) + balanceOf(bankOf(ref))]),
      ),
      us: balanceOf(US) + balanceOf(bankOf(US)),
      disputed: balanceOf(DISPUTED),
    }),
    payments: () => [...payments.values()].map(viewPayment),
    takeEvents() {
      const taken = events;
      events = [];
      return taken;
    },
    signEvent,
  };

  return fake;
}
