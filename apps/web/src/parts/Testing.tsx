'use client';
import { useEffect, useRef, useState } from 'react';

import type { Entry } from '../offline/entries.ts';
import type { setLeave, stopTesting, Testing, write } from '../world.ts';
import type { Button as ButtonOfApp } from './Button.tsx';

// What only a tester needs. It imports nothing of the app and gets it from there: with an import of its own the build cuts
// the first page, which has all of this already, into other files, and that page gets larger for everybody.

type World = Record<'write', typeof write> &
  Record<'setLeave', typeof setLeave> &
  Record<'stopTesting', typeof stopTesting>;

/** Opens the app as one of the two test people (../world.ts). */
export function startTesting(next: Testing, set: typeof write): void {
  // A test buyer who gets a shop stays a buyer until they choose, or they would sell below a bar that says "buyer".
  localStorage.setItem(`testing-u:${next[next.side]}:side`, JSON.stringify(next.side));
  set(next);
  location.replace(next.side === 'buyer' ? '/cards' : '/inventory');
}

/** Longer than this nobody waits for a photo. */
const LONGEST_MS = 5_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface BarProps {
  now: Testing;
  app: World & {
    Button: typeof ButtonOfApp;
    /** What is not sent yet of this person. */
    readUnsent: () => Promise<Entry[]>;
    sendNow: () => Promise<void>;
  };
}

/**
 * Stands above every page of the test world, so that nobody takes it for the real one. Everything else that stays at the
 * upper edge is below it, because its height is --safe-top.
 */
export function TestBar({ now, app }: BarProps) {
  const { Button } = app;
  const bar = useRef<HTMLElement>(null);
  /** The button that was tapped, while something goes out. */
  const [sending, setSending] = useState<'change' | 'stop'>();

  useEffect(() => {
    const { style } = document.documentElement;
    const watch = new ResizeObserver(() => {
      style.setProperty('--safe-top', `${bar.current?.offsetHeight}px`);
    });
    if (bar.current) watch.observe(bar.current);
    return () => watch.disconnect();
  }, []);

  /**
   * What they have not sent yet would be lost with this page. The other one would not see what they have just made, and
   * nothing would say why. Not without a connection.
   */
  const sendRest = async (way: 'change' | 'stop') => {
    const end = Date.now() + LONGEST_MS;
    while (navigator.onLine && Date.now() < end) {
      const unsent = await app.readUnsent();
      if (!unsent.some(({ state }) => state === 'waiting')) return;
      setSending(way);
      await app.sendNow(); // the part that sends can still be on its way itself, and then this does nothing
      await pause(200);
    }
  };
  const leave = (way: 'change' | 'stop', open: () => void) => {
    Promise.race([sendRest(way), pause(LONGEST_MS)]).then(open, open);
  };
  useEffect(() => app.setLeave((open) => leave('stop', open)));

  const side = now.side === 'buyer' ? 'seller' : 'buyer';
  return (
    <section ref={bar} className="test-bar" aria-label="Testing mode">
      <p>Testing as a {now.side}</p>
      <div>
        <Button
          isBusy={sending === 'change'}
          isDisabled={sending === 'stop'}
          onTap={() => leave('change', () => startTesting({ ...now, side }, app.write))}
        >
          {sending === 'change' ? 'Sending.' : `Be the ${side}`}
        </Button>
        <Button
          isBusy={sending === 'stop'}
          isDisabled={sending === 'change'}
          onTap={() => app.stopTesting()}
        >
          {sending === 'stop' ? 'Sending.' : 'Stop testing'}
        </Button>
      </div>
    </section>
  );
}
