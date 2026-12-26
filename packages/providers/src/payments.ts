import type { PaidPlan } from '@app/domain';

/**
 * The service that charges buyers, holds the money, pays sellers and sells plans: Stripe, or a stand-in.
 *
 * Everything is in US dollars and whole cents. Nothing here writes to our database, and nothing may be called
 * inside a transaction. A key makes a request that is sent twice count once.
 *
 * A function that does not get a clear answer throws ProviderUnavailableError: we do not know what happened,
 * and have to look before we try something else. A clear no is a ProviderRefusedError.
 */
export interface PaymentProvider {
  /** Something new may begin: a card to pay with, a purchase, a plan. What has begun goes on without it. */
  readonly isOn: boolean;
  /** There is a key. Without one every function throws PaymentsOffError. */
  readonly canAsk: boolean;

  // Sellers

  /**
   * Gives the same account when it is called again with the same words. Another email address, handle or version
   * makes a second one, so save the first before anything else.
   */
  createSellerAccount: (seller: {
    sellerId: string;
    email: string;
    handle: string;
    /** Has to change after an account was closed, or that one can come back. */
    version?: number;
  }) => Promise<{ accountRef: string }>;
  /** A page of the provider. The link works once and for minutes: never store or log it. */
  createSellerLink: (link: {
    accountRef: string;
    page: 'onboarding' | 'dashboard';
  }) => Promise<{ url: string }>;
  readSellerAccount: (accountRef: string) => Promise<SellerAccountState>;

  // Cards of buyers. The provider keeps them, and we never see a number.

  createCustomer: (person: { userId: string }) => Promise<{ customerRef: string }>;
  /** The app finishes it with the provider. The secret is only for this person: never store or log it. */
  startSavingCard: (customerRef: string) => Promise<{ clientSecret: string }>;
  /** Also the way to find out whether a card belongs to someone. */
  listCards: (customerRef: string) => Promise<SavedCard[]>;
  /** false = this customer has no such card. */
  removeCard: (card: { customerRef: string; cardRef: string }) => Promise<boolean>;

  // Payments. Making one moves no money, so that it can be saved first and stopped for good later.

  createPayment: (payment: {
    key: string;
    saleId: string;
    customerRef: string;
    amountCents: number;
  }) => Promise<{ paymentRef: string }>;
  /** Charges the card. The buyer is not there, so the bank can ask for them. */
  confirmPayment: (payment: {
    key: string;
    paymentRef: string;
    cardRef: string;
  }) => Promise<Payment>;
  readPayment: (paymentRef: string) => Promise<Payment>;
  /** Only "cancelled" in the answer means that it can never succeed. It can be paid already. */
  cancelPayment: (paymentRef: string) => Promise<Payment>;
  /**
   * How far all of it has gone back. Someone can have given back a part by hand: then it is undefined until the
   * rest was tried too.
   */
  findRefund: (paymentRef: string) => Promise<Refund | undefined>;
  /** All of it, or what is left. */
  refund: (refund: { key: string; paymentRef: string }) => Promise<Refund>;
  /** undefined = there is none with this id, or it is not for a payment. */
  readRefund: (ref: string) => Promise<Refund | undefined>;

  // The share of the seller

  findTransfer: (saleId: string) => Promise<Transfer | undefined>;
  /** From the money of this charge to the balance of the seller. */
  transfer: (transfer: {
    key: string;
    saleId: string;
    accountRef: string;
    chargeRef: string;
    amountCents: number;
  }) => Promise<Transfer>;
  /** Takes all of it back. Refused when the balance of the seller is too low. */
  reverse: (reversal: { key: string; transferRef: string }) => Promise<{ reversalRef: string }>;

  // What happened without us

  readChargeback: (ref: string) => Promise<Chargeback>;
  listChargebacks: (since: Date) => Promise<Chargeback[]>;
  listRefunds: (since: Date) => Promise<Refund[]>;

  // Plans

  /** Like createSellerAccount(). Not the customer with the cards of the owner. */
  createBillingCustomer: (seller: {
    sellerId: string;
    email: string;
  }) => Promise<{ customerRef: string }>;
  /** Makes the page where a plan is bought, or gives the one that was made for this row. */
  openCheckout: (checkout: CheckoutRequest) => Promise<Checkout>;
  /** It can have been paid already. Then it is complete. */
  closeCheckout: (checkoutRef: string) => Promise<'expired' | 'complete'>;
  /** The page with the card and the invoices, where someone also changes the plan. Never store the link. */
  openPortal: (customerRef: string) => Promise<{ url: string }>;
  readSubscriptions: (customerRef: string) => Promise<ProviderSubscription[]>;
  /** The same again on one that is over changes nothing. */
  cancelSubscription: (subscription: {
    subscriptionRef: string;
    when: 'period_end' | 'now';
  }) => Promise<void>;

  /**
   * Checks who sent a webhook. null = an event that we do not use. It only says what to look at again, so an
   * event that comes late, twice or in the wrong order does no harm. Throws InvalidSignatureError.
   */
  readEvent: (rawBody: Uint8Array, signature: string | undefined) => ProviderEvent | null;
  /** What is not set up as the app needs it, for a person to read. */
  findProblems: () => Promise<string[]>;
}

export interface SellerAccountState {
  /** We can pay the seller, and the provider can pay their bank. */
  enabled: boolean;
  /** details: the seller has to open the page again. review: wait. support: only a person can help. */
  need: 'details' | 'review' | 'support' | null;
}

export interface SavedCard {
  ref: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

export interface Payment {
  ref: string;
  /** null = not one of ours, such as a plan. */
  saleId: string | null;
  amountCents: number;
  paidCents: number;
  refundedCents: number;
  /** What a transfer takes the money from. null = nothing was charged. */
  chargeRef: string | null;
  /**
   * unconfirmed: made, and nobody has tried to charge it. pending: the bank has not answered yet.
   * declined: refused, and the buyer can pay in another way. confirm: the bank wants to ask the buyer.
   */
  status: 'unconfirmed' | 'pending' | 'declined' | 'confirm' | 'paid' | 'cancelled';
  /** For the buyer to finish it, only while it is unconfirmed, declined or confirm. Never store or log it. */
  clientSecret: string | null;
}

export interface Refund {
  ref: string;
  paymentRef: string;
  /** It can still fail days after it was done. */
  status: 'pending' | 'done' | 'failed';
}

export interface Transfer {
  ref: string;
  amountCents: number;
  takenBackCents: number;
}

/** A buyer has asked their bank for the money. Not one of our own disputes. */
export interface Chargeback {
  ref: string;
  paymentRef: string | null;
  status: 'open' | 'won' | 'lost';
  /** false = the provider uses a word that we do not know, and a person has to look. */
  isKnown: boolean;
  /** Whether we can still end it with a refund. */
  isRefundable: boolean;
  amountCents: number;
  reason: string;
  respondBy: Date | null;
}

export interface CheckoutRequest {
  /** Of our row. It is the key of the request and comes back with the subscription. */
  subscriptionId: string;
  customerRef: string;
  plan: PaidPlan;
  priceCents: number;
  expiresAt: Date;
}

export interface Checkout {
  checkoutRef: string;
  state: 'open' | 'complete' | 'expired';
  /** Only while it is open. */
  url: string | null;
}

export interface ProviderSubscription {
  ref: string;
  /** Our row, as openCheckout() was told. null = made by hand at the provider. */
  subscriptionId: string | null;
  /** null = a price that we do not know. */
  plan: PaidPlan | null;
  /** incomplete: the first payment has not come. stopped: unpaid or paused, and not over. */
  status: 'incomplete' | 'active' | 'past_due' | 'stopped' | 'ended';
  periodEndsAt: Date;
  /** null = it goes on. */
  endsAt: Date | null;
  /** Its last bill. A subscription can be over, and its last month paid. */
  isPaid: boolean;
}

export interface ProviderEvent {
  id: string;
  type: string;
  about: 'payment' | 'refund' | 'transfer' | 'chargeback' | 'seller_account' | 'subscription';
  /** What to read again. For a subscription it is the subscription or the checkout. */
  ref: string;
}
