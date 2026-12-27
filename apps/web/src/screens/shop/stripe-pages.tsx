'use client';
import { useEffect, useEffectEvent, useState } from 'react';

import type { Route } from '../../api/call.ts';
import { isUnclear } from '../../api/repeat.ts';
import { type Send, useSend } from '../../api/use-send.ts';
import { readOwn, writeOwn } from '../../kept.ts';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { replace, useAddress } from '../../router.tsx';
import { run } from '../../run.ts';

const AWAY = 'at-stripe';

/** Leaves the app for a page of Stripe. Its address opens private data, so it is kept nowhere. */
export function goToStripe(url: string): void {
  writeOwn(AWAY, true);
  location.assign(url);
}

export interface CameBack {
  /** What the address says, such as checkout=done. Anybody can write that, so it is never a proof. */
  says: URLSearchParams;
  /** Our server asks Stripe how it really stands. */
  refresh: Send<'POST /v1/seller/refresh'>;
}

/** For whoever comes back from a page of Stripe: we ask there what has changed, before the page says anything about it. */
export function useCameBack(): CameBack {
  const { path, query } = useAddress();
  const [says] = useState(query);
  const refresh = useSend('POST /v1/seller/refresh', {
    refresh: ['GET /v1/subscriptions', 'GET /v1/seller/onboarding', 'GET /v1/me'],
  });
  const ask = useEffectEvent(() => {
    const isBack = readOwn<boolean>(AWAY) === true || says.toString() !== '';
    if (!isBack) return;
    writeOwn(AWAY, undefined);
    replace(path); // loading the page again is no news about Stripe
    run(() => refresh.send({}));
  });
  useEffect(() => ask(), []);
  return { says, refresh };
}

/** A page of Stripe that did not open. Without an answer nothing has happened: nobody has typed a card number yet. */
export function NotOpened({
  by,
  onAgain,
}: {
  by: Pick<Send<Route>, 'route' | 'error' | 'goesOnAt'>;
  onAgain: () => unknown;
}) {
  if (by.error === undefined || by.goesOnAt !== undefined || !isUnclear(by.error)) {
    return <Refused by={by} onAgain={onAgain} />;
  }
  return (
    <Note
      kind="bad"
      text="We got no answer. Nothing was paid."
      action={{ label: 'Try again', onTap: onAgain }}
    />
  );
}
