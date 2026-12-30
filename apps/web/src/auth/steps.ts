import { inRoom } from '../world.ts';
import type { Contact } from './session.ts';

/** How somebody wants to buy a card, and who pays for sending it. */
export interface OfferTerms {
  channel: 'booth' | 'online';
  shippingPaidBy: 'buyer' | 'seller';
  /** Only when the buyer pays for it. */
  shippingCents: number | null;
}

/** What somebody wanted to do before we asked who they are. */
export type Wish =
  | { what: 'follow'; itemId?: string; sellerHandle?: string; showId?: string }
  | { what: 'offer'; itemId: string; amountCents: number; terms?: OfferTerms }
  | { what: 'message'; itemId: string; text: string }
  /** "Tell me when one is for sale". `itemId` when it began on the page of a card. */
  | { what: 'want'; itemId?: string };

/**
 * Where somebody is in the sign-in. It has to outlive the page: the phone can close the app while its owner looks for
 * the code in the mail.
 */
export interface SignIn {
  /** A path of ours, see safePath(). */
  next: string;
  wish?: Wish;
  /** Where the code went, and when. */
  to?: Contact;
  sentAt?: number;
}

const key = () => inRoom('signin');
/** As long as a code is worth looking for. */
const KEPT_MS = 30 * 60_000;

export function readSignIn(): SignIn | undefined {
  const found = localStorage.getItem(key());
  if (found === null) return undefined;
  const { savedAt, ...step } = JSON.parse(found) as SignIn & { savedAt: number };
  const age = Date.now() - savedAt;
  if (age >= 0 && age < KEPT_MS) return step;
  forgetSignIn();
  return undefined;
}

export function saveSignIn(step: SignIn): void {
  try {
    localStorage.setItem(key(), JSON.stringify({ ...step, savedAt: Date.now() }));
  } catch {
    // The phone is full. Whoever it asks for a code goes on, and has to type the rest once more.
  }
}

/** The code is used. What the person wanted to do is still to come. */
export function endSignIn(): void {
  const { next, wish } = readSignIn() ?? {};
  if (next === undefined || wish === undefined) forgetSignIn();
  else saveSignIn({ next, wish });
}

export const forgetSignIn = (): void => localStorage.removeItem(key());

/** The wish, once, when it is about this. A sheet then opens again with what was typed. */
export function takeWish<W extends Wish['what']>(
  what: W,
  itemId?: string,
): Extract<Wish, { what: W }> | undefined {
  const step = readSignIn();
  const wish = step?.wish;
  if (wish?.what !== what || (itemId !== undefined && wish.itemId !== itemId)) return undefined;
  forgetSignIn();
  return wish as Extract<Wish, { what: W }>; // `what` was compared
}

/** The address of a step that comes back to `next` afterwards. */
export const stepFor = (path: '/sign-in' | '/welcome', next: string): string =>
  `${path}?next=${encodeURIComponent(next)}`;

/** The same for a stranger who wants to do something. The wish stays on the phone and never gets into an address. */
export function signInFirst(next: string, wish: Wish): string {
  saveSignIn({ next, wish });
  return stepFor('/sign-in', next);
}

/**
 * An address can come from anywhere. Only a path of this app is good, so nobody is sent to another page after signing in.
 * "/" is the website: whoever wants to go there means the start of the app.
 */
export function safePath(path: string | null | undefined): string {
  const start = '/cards';
  if (!path?.startsWith('/')) return start;
  // As a browser reads it: "/\evil.example" and "//evil.example" are other hosts.
  const here = 'https://here.invalid';
  if (!URL.canParse(path, here)) return start;
  const url = new URL(path, here);
  if (url.origin !== here || url.pathname.startsWith('//')) return start;
  return (url.pathname === '/' ? start : url.pathname) + url.search;
}
