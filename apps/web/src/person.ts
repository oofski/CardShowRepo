import { useSyncExternalStore } from 'react';

import type { Answer } from './api/call.ts';
import { type Asked, useAnswer } from './api/use-answer.ts';
import { useOwn, writeOwn } from './kept.ts';
import type { Audience } from './screens.ts';
import { useServices } from './services.tsx';

export type Me = Answer<'GET /v1/me'>;
export type Settings = Answer<'GET /v1/settings'>;
export type Shop = Me['sellers'][number];

/** Who is in front of the phone, as far as we know. */
export type Who =
  | { state: 'nobody' }
  | { state: 'loading' }
  /** Signed in, and the API has not answered yet on this phone. */
  | { state: 'unknown'; asked: Asked<Me> }
  | { state: 'no_account' }
  | { state: 'suspended' }
  | { state: 'account'; me: Me };

export function useIsSignedIn(): boolean {
  const { auth } = useServices();
  return useSyncExternalStore(
    auth.subscribe,
    () => auth.read() !== undefined,
    () => false,
  );
}

export function useWho(): Who {
  const isSignedIn = useIsSignedIn();
  const asked = useAnswer('GET /v1/me', isSignedIn ? {} : 'skip');
  if (!isSignedIn) return { state: 'nobody' };
  if (asked.error?.code === 'account_required') return { state: 'no_account' };
  if (asked.error?.code === 'account_suspended') return { state: 'suspended' };
  if (asked.data !== undefined) return { state: 'account', me: asked.data };
  return asked.error === null ? { state: 'loading' } : { state: 'unknown', asked };
}

/** Without a connection it is what the API said last, and then without the email address and the phone number. */
export function useMe(): Me | undefined {
  const who = useWho();
  return who.state === 'account' ? who.me : undefined;
}

/** The shop that this person works for, or the one that they have chosen of several. Always send its sellerId. */
export function useShop(): Shop | undefined {
  const me = useMe();
  const [chosen] = useOwn<string | undefined>('shop', undefined);
  return me?.sellers.find(({ sellerId }) => sellerId === chosen) ?? me?.sellers[0];
}

export const chooseShop = (sellerId: string): void => writeOwn('shop', sellerId);

/** Undefined until the API has answered once on this phone. */
export function useSettings(): Settings | undefined {
  return useAnswer('GET /v1/settings', {}).data;
}

/** Whether somebody can pay online. Say nothing about shipping, bids, payment cards and plan prices otherwise. */
export function usePayments(): boolean {
  return useSettings()?.onlinePayments ?? false;
}

/** What happens when this person opens a screen for these people. */
export type Admission =
  | 'in'
  | 'wait'
  /** Nobody can say it without a connection. */
  | 'unknown'
  | 'sign_in'
  | 'welcome'
  | 'notices'
  | 'sell'
  /** "This is not here." We do not say that there is something for others. */
  | 'not_here';

export function admit(audience: Audience, who: Who): Admission {
  // Whoever is locked out reads why, and can answer. They sign out to look around like everybody else.
  if (who.state === 'suspended') return audience === 'suspended' ? 'in' : 'notices';
  if (audience === 'anyone') return 'in';
  if (who.state === 'nobody') return 'sign_in';
  if (who.state === 'loading') return 'wait';
  if (who.state === 'unknown') return 'unknown';
  if (who.state === 'no_account') return audience === 'person' ? 'in' : 'welcome';
  const { isAdmin, sellers } = who.me;
  if (audience === 'admin') return isAdmin ? 'in' : 'not_here';
  if (audience === 'shop' || audience === 'owner') {
    if (sellers.length === 0) return 'sell';
    if (audience === 'owner' && !sellers.some(({ role }) => role === 'owner')) return 'not_here';
  }
  return 'in';
}
