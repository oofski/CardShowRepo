'use client';
import { useEffect, useRef, useState } from 'react';

import type { Entry } from '../offline/entries.ts';
import { mayGo, startTesting, type Unsaved } from '../start-testing.ts';
import type { setLeave, stopTesting, Testing, write } from '../world.ts';
import type { Button as ButtonOfApp } from './Button.tsx';

export { mayFollow } from '../start-testing.ts'; // for the app, which loads only this file

// What only a tester needs. It imports nothing of the first page and gets it from there: with an import of its own the build
// cuts that page, which has all of this already, into other files, and it gets larger for everybody.

interface World {
  write: typeof write;
  setLeave: typeof setLeave;
  stopTesting: typeof stopTesting;
}

/** Longer than this nobody waits for a photo. */
const LONGEST_MS = 5_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface BarProps {
  now: Testing;
  app: World &
    Unsaved & {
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

  /** Real news has come. */
  const [hasNews, setNews] = useState(false);
  useEffect(() => {
    // The phone makes no sound for an app that is open (server/service-worker.ts), and this page only has the news of the
    // test person.
    const hear = ({ data }: MessageEvent<unknown>) => data === 'news' && setNews(true);
    const { serviceWorker } = navigator;
    serviceWorker?.addEventListener('message', hear);
    return () => serviceWorker?.removeEventListener('message', hear);
  }, []);
  useEffect(() => {
    // Safari has opened real news. Nothing loads when they were on that page already.
    const look = () => {
      if (location.hash !== '#own') return;
      app.write(undefined);
      location.replace(location.pathname + location.search);
    };
    addEventListener('hashchange', look);
    return () => removeEventListener('hashchange', look);
  }, [app]);

  useEffect(() => {
    // Over a sheet or a large photo the bar is in view, and the browser lets nobody tap it: the dialog gets that tap.
    const press = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLDialogElement)) return;
      const buttons = Array.from(bar.current?.querySelectorAll('button') ?? []);
      const button = buttons.find((one) => {
        const { left, right, top, bottom } = one.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        return x >= left && x <= right && y >= top && y <= bottom;
      });
      if (button === undefined) return;
      event.stopPropagation(); // the dialog stays, in case they stay
      button.click();
    };
    document.addEventListener('click', press, { capture: true });
    return () => document.removeEventListener('click', press, { capture: true });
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
  const leave = async (way: 'change' | 'stop', open: () => void) => {
    if (!(await mayGo(app))) return;
    await Promise.race([sendRest(way), pause(LONGEST_MS)]).catch(() => {});
    open();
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
      <div role="status">
        {hasNews && <Button onTap={() => app.stopTesting('/news')}>You have real news.</Button>}
      </div>
    </section>
  );
}
