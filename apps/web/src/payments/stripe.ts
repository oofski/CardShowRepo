/**
 * The script of Stripe, which only comes from their own address: a card number must never touch our code. It belongs to
 * the same version of their API as our server (packages/providers/src/stripe-client.ts), so change the two together.
 */
const SCRIPT = 'https://js.stripe.com/endive/stripe.js';

/** What we use of it. Its whole description is the package @stripe/stripe-js. */
export interface Stripe {
  elements: (options: { clientSecret: string; appearance?: object }) => StripeForm;
  confirmSetup: (options: ConfirmOptions) => Promise<{ error?: StripeProblem }>;
  confirmPayment: (options: ConfirmOptions) => Promise<{ error?: StripeProblem }>;
}
export interface StripeForm {
  create: (
    kind: 'payment',
    options?: object,
  ) => {
    mount: (place: HTMLElement) => void;
    on: (event: 'ready' | 'loaderror', listener: () => void) => void;
    destroy: () => void;
  };
  /** Says under each field what is wrong with it. */
  submit: () => Promise<{ error?: StripeProblem }>;
}
interface ConfirmOptions {
  elements: StripeForm;
  /** Cards never leave the page: the bank asks in a window of Stripe on top of it. So no secret gets into an address. */
  redirect: 'if_required';
}
export interface StripeProblem {
  type: string;
  /** Written for the person, when it is about the card. */
  message?: string;
}

type Start = (key: string) => Stripe;

let loading: Promise<Start> | undefined;

/** Loads it once, when the first form opens, so nobody at Stripe hears of the people who only look at cards. */
export async function loadStripe(key: string): Promise<Stripe> {
  loading ??= new Promise<Start>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.addEventListener('load', () => {
      const { Stripe: start } = globalThis as { Stripe?: Start };
      if (start) resolve(start);
      else reject(new Error('The script of Stripe has changed'));
    });
    script.addEventListener('error', () => {
      script.remove();
      reject(new Error('The script of Stripe did not load'));
    });
    document.head.append(script);
  });
  try {
    return (await loading)(key);
  } catch (error) {
    loading = undefined; // the next form tries again
    throw error;
  }
}
