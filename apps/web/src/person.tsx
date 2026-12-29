'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, use, useSyncExternalStore } from 'react';

import { type Answer, ApiError, type Route } from './api/call.ts';
import { askAgain } from './api/queries.ts';
import { useAnswer } from './api/use-answer.ts';
import { readMe, useOwn, writeMe, writeOwn } from './kept.ts';
import { run } from './run.ts';
import type { Audience } from './screens.ts';
import { type Services, useServices } from './services.tsx';
import { type Side, sideOf, toKeep } from './side.ts';

export type Me = Answer<'GET /v1/me'>;
export type Settings = Answer<'GET /v1/settings'>;
export type Shop = Me['sellers'][number];

/** Who is in front of the phone, as far as we know. */
export type Who =
  | { state: 'nobody' }
  | { state: 'loading'; reload: () => void }
  /** Signed in, and the API has not answered yet on this phone. */
  | { state: 'unknown'; asked: { route: Route; error: ApiError; reload: () => void } }
  | { state: 'no_account' }
  | { state: 'suspended' }
  | { state: 'account'; me: Me };

const WhoContext = createContext<Who>({ state: 'nobody' });
export const useWho = (): Who => use(WhoContext);

/** Two refusals say something about the person, so they are answers here. A form that is open stays while we ask again. */
type Known = Exclude<Who, { state: 'nobody' | 'loading' | 'unknown' }>;

const KEY = ['GET /v1/me', 'who'];

export async function askWho(
  { auth, call }: Pick<Services, 'auth' | 'call'>,
  signal?: AbortSignal,
): Promise<Known> {
  const asked = auth.read()?.userId;
  /** For the next start without a connection. Somebody else can have signed in by now, and this is not about them. */
  const keep = (me: Me | undefined) => {
    if (auth.read()?.userId === asked) writeMe(me);
  };
  try {
    const me = await call('GET /v1/me', {}, { ...(signal && { signal }) });
    keep({ ...me, email: null, phone: null }); // nobody else should read these there
    return { state: 'account', me };
  } catch (reason) {
    const code = reason instanceof ApiError ? reason.code : undefined;
    if (code !== 'account_required' && code !== 'account_suspended') throw reason;
    keep(undefined);
    return { state: code === 'account_required' ? 'no_account' : 'suspended' };
  }
}

/** Asks once for the whole app. When something about the person has changed, load 'GET /v1/me' again. */
export function WhoIsHere({ children }: { children: ReactNode }) {
  const { auth, call } = useServices();
  const queries = useQueryClient();
  const isSignedIn = useSyncExternalStore(
    auth.subscribe,
    () => auth.read() !== undefined,
    () => false,
  );
  const { data, error } = useQuery<Known, ApiError>({
    queryKey: KEY,
    enabled: isSignedIn,
    initialData: () => {
      const me = readMe<Me>();
      return me && { state: 'account', me };
    },
    initialDataUpdatedAt: 0,
    queryFn: ({ signal }) => askWho({ auth, call }, signal),
  });
  let who: Who = { state: 'nobody' };
  if (isSignedIn) {
    const reload = () => run(() => askAgain(queries, KEY));
    who =
      data ??
      (error === null
        ? { state: 'loading', reload }
        : { state: 'unknown', asked: { route: 'GET /v1/me', error, reload } });
  }
  return <WhoContext value={who}>{children}</WhoContext>;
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

/** Whether the app is for buying or for selling now. Missing for strangers and for whoever is locked out. */
export function useSide(): Side | undefined {
  const me = useMe();
  const [chosen] = useOwn<Side | undefined>('side', undefined);
  return me && sideOf(me.sellers.length > 0, chosen);
}

export const chooseSide = (side: Side, hasShop: boolean): void =>
  writeOwn('side', toKeep(side, hasShop));

/** The cards that this person keeps. undefined: there is none yet, or this phone knows only what an older app has kept. */
export const useCollection = (): NonNullable<Me['collection']> | undefined =>
  useMe()?.collection ?? undefined;

/** Undefined until the API has answered once on this phone. */
export function useSettings(): Settings | undefined {
  return useAnswer('GET /v1/settings', {}).data;
}

/** Whether somebody can pay online. Say nothing about shipping, bids, payment cards and plan prices otherwise. */
export function usePayments(): boolean {
  return useSettings()?.onlinePayments ?? false;
}

/** Only when the API has said so. What has begun with payments is not called over because a phone knows nothing yet. */
export const useNoPayments = (): boolean => useSettings()?.onlinePayments === false;

/** What happens when this person opens a screen for these people. */
export type Admission =
  | 'in'
  | 'wait'
  /** Nobody can say it without a connection. */
  | 'unknown'
  | 'sign_in'
  | 'welcome'
  /** This step of the sign-in is done. On to what they wanted to do. */
  | 'next'
  | 'notices'
  | 'sell'
  /** "This is not here." We do not say that there is something for others. */
  | 'not_here';

export function admit(audience: Audience, who: Who): Admission {
  // Whoever is locked out reads why, and can answer. They sign out to look around like everybody else.
  if (who.state === 'suspended') return audience === 'suspended' ? 'in' : 'notices';
  if (audience === 'anyone') return 'in';
  if (who.state === 'nobody') return audience === 'stranger' ? 'in' : 'sign_in';
  if (who.state === 'loading') return 'wait';
  if (who.state === 'unknown') return audience === 'stranger' ? 'next' : 'unknown';
  if (who.state === 'no_account') return audience === 'person' ? 'in' : 'welcome';
  if (audience === 'stranger' || audience === 'person') return 'next';
  const { isAdmin, sellers } = who.me;
  if (audience === 'admin') return isAdmin ? 'in' : 'not_here';
  if (audience === 'shop' || audience === 'owner') {
    if (sellers.length === 0) return 'sell';
    if (audience === 'owner' && !sellers.some(({ role }) => role === 'owner')) return 'not_here';
  }
  return 'in';
}
