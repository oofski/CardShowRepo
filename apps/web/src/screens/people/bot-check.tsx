'use client';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { Note } from '../../parts/Note.tsx';

// https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
interface Turnstile {
  render: (
    place: HTMLElement,
    options: {
      sitekey: string;
      theme: 'light';
      size: 'flexible';
      callback: (proof: string) => void;
      'expired-callback': () => void;
      'error-callback': () => void;
    },
  ) => string | null | undefined;
  remove: (id: string) => void;
}
const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loading: Promise<Turnstile> | undefined;
/** Only a page that asks for a code loads something from Cloudflare. */
function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      loading = undefined; // the next try asks for it again
      reject(new Error('The script did not load'));
    };
    script.src = SCRIPT;
    script.onload = () => {
      const { turnstile } = globalThis as { turnstile?: Turnstile };
      if (turnstile === undefined) fail();
      else resolve(turnstile);
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return loading;
}

/** What shows the sign-in server that a person asks. `take()` gives it, once: each one is good for one request. */
export interface Proof {
  isReady: boolean;
  take: () => string | undefined;
  box: ReactNode;
}
const NOT_NEEDED: Proof = { isReady: true, take: () => undefined, box: null };

/** Without a key (Q77) nothing is needed. */
export function useProof(siteKey: string | undefined): Proof {
  const [round, setRound] = useState(0);
  const [proof, setProof] = useState<string>();
  if (siteKey === undefined) return NOT_NEEDED;
  const begin = () => {
    setProof(undefined);
    setRound(round + 1);
  };
  return {
    isReady: proof !== undefined,
    take: () => {
      begin();
      return proof;
    },
    box: <BotCheck key={round} siteKey={siteKey} onProof={setProof} onAgain={begin} />,
  };
}

function BotCheck({
  siteKey,
  onProof,
  onAgain,
}: {
  siteKey: string;
  onProof: (proof: string | undefined) => void;
  onAgain: () => void;
}) {
  const place = useRef<HTMLDivElement>(null);
  const [hasFailed, setFailed] = useState(false);
  useEffect(() => {
    let end: (() => void) | undefined;
    let isOver = false;
    loadTurnstile().then(
      (turnstile) => {
        if (isOver || place.current === null) return;
        const id = turnstile.render(place.current, {
          sitekey: siteKey,
          theme: 'light',
          size: 'flexible',
          callback: (proof) => {
            setFailed(false); // it goes on trying by itself
            onProof(proof);
          },
          'expired-callback': () => onProof(undefined), // it makes a new one by itself
          'error-callback': () => setFailed(true),
        });
        if (id) end = () => turnstile.remove(id);
      },
      () => setFailed(true),
    );
    return () => {
      isOver = true;
      end?.();
    };
  }, [siteKey, onProof]);
  return (
    <>
      <div ref={place} />
      {hasFailed && (
        <Note
          kind="bad"
          text="The check that you are a person did not load."
          action={{ label: 'Try again', onTap: onAgain }}
        />
      )}
    </>
  );
}
