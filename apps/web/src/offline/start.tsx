'use client';
import { useEffect, useEffectEvent, useState } from 'react';

const HOUR = 60 * 60_000;
/** The version that this tab has loaded the page again for. Once for each, or a mistake could go on for ever. */
const MARK = 'loaded-again';

const ownVersion = () =>
  document.querySelector('meta[name=version]')?.getAttribute('content') ?? 'unknown';
const findRegistration = async () => navigator.serviceWorker?.getRegistration();

/** Waits until a new version has taken over. false = it could not be installed. */
function takesOver(next: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const look = () => {
      if (next.state === 'activated') resolve(true);
      if (next.state === 'redundant') resolve(false);
    };
    next.addEventListener('statechange', look);
    look();
  });
}

type Next = 'this' | 'another' | 'off';

/**
 * Which version the phone opens next. off = none, it asks the server, because of SERVICE_WORKER=off. Only the version in
 * charge knows: the files of others can be on the phone too, and Safari does not always tell a new one that it is its turn.
 */
async function askForNext(): Promise<Next> {
  const inCharge = (await findRegistration())?.active;
  if (inCharge === undefined || inCharge === null) return 'this'; // the very first one still arrives
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.addEventListener('message', ({ data }: MessageEvent<Next>) => resolve(data), {
      once: true,
    });
    port1.start();
    inCharge.postMessage(ownVersion(), [port2]);
  });
}

/** false = that did not help the last time. */
function loadPageAgain(): boolean {
  if (sessionStorage.getItem(MARK) === ownVersion()) return false;
  sessionStorage.setItem(MARK, ownVersion());
  location.reload();
  return true;
}

/**
 * For when somebody refuses this version of the app, as the API does with 426 and Supabase with captcha_failed. The page
 * loads again with the new one. false = there is none, or it does not arrive.
 */
export async function loadNewVersion(): Promise<boolean> {
  const registration = await findRegistration();
  if (registration === undefined) return loadPageAgain();
  // It is here already, and this page still runs the old one.
  if ((await askForNext()) !== 'this' && loadPageAgain()) return true;
  const findNext = () => registration.installing ?? registration.waiting;
  if (findNext() === null) {
    try {
      await registration.update();
    } catch {
      return false; // no connection
    }
  }
  const next = findNext();
  if (next === null || !(await takesOver(next))) return false;
  location.reload();
  return true;
}

/**
 * For a page that is broken, in place of location.reload(): the phone would open the same version again, also when the
 * one that repairs it is here already.
 */
export function loadAgain(): void {
  // On a bad connection the browser goes on loading the new one after this page is gone.
  const patience = new Promise<false>((resolve) => setTimeout(resolve, 5_000, false));
  Promise.race([loadNewVersion(), patience]).then(
    (isComing) => {
      if (!isComing) location.reload();
    },
    () => location.reload(),
  );
}

/**
 * Loads the reader of codes for later, so that a hall without Wi-Fi does not matter. Only for people with a shop or a
 * collection, and for whoever looks up a slab: it is half as large as the whole app.
 */
export function keepReader(): void {
  const ask = () => {
    navigator.serviceWorker?.ready.then(
      ({ active }) => active?.postMessage('keep the rest'),
      () => {},
    );
  };
  // Safari has no requestIdleCallback.
  if ('requestIdleCallback' in globalThis) requestIdleCallback(ask);
  else setTimeout(ask, 3_000);
}

/**
 * Keeps the app on the phone (src/server/service-worker.ts), and brings a new version when nobody is busy.
 * `canReload` says whether nothing would be lost, such as what somebody has typed.
 */
export function Start({ canReload }: { canReload: () => boolean }) {
  const [isNew, setNew] = useState(false);
  const mayReload = useEffectEvent(canReload);

  useEffect(() => {
    const container = navigator.serviceWorker;
    if (container === undefined) return; // an old browser, or a private window
    const end = new AbortController();
    const { signal } = end;
    let registration: ServiceWorkerRegistration | undefined;
    let lookedAt = Date.now();
    /** The phone opens another version by now. */
    let isOld = false;

    const isHidden = () => document.visibilityState === 'hidden';
    /** While somebody looks at the page, they decide. */
    const follow = (isAsked: boolean) => {
      isOld = true;
      if (isAsked || !mayReload() || !loadPageAgain()) setNew(true);
    };
    /** Another version may have taken over, or a former one again. */
    const compare = async () => {
      const next = await askForNext();
      if (next === 'this') {
        isOld = false;
        setNew(false);
      } else {
        // Switched off, because something is broken. So nobody is asked.
        follow(next === 'another' && !isHidden());
      }
    };
    const begin = async () => {
      registration = await container.register('/sw.js', { updateViaCache: 'none' });
      // A version can take over while the page loads. Nobody has begun anything here yet.
      if (container.controller !== null && (await askForNext()) === 'another') follow(false);
      // A page that opened in the very moment in which the first version took over is left out by the browser.
      const { active } = await container.ready;
      if (container.controller === null) active?.postMessage('take this page');
    };
    const look = () => {
      compare().catch(() => {}); // the page goes on as it is
    };

    container.addEventListener('controllerchange', look, { signal });
    // Safari keeps a page for the way back from another website, and it does not hear of anything in the meantime.
    addEventListener('pageshow', ({ persisted }) => persisted && look(), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (isHidden() && isOld) follow(false);
        if (isHidden() || Date.now() - lookedAt < HOUR) return;
        lookedAt = Date.now();
        registration?.update().catch(() => {}); // no connection. The next time will do
      },
      { signal },
    );
    // After the page itself, or the two share a bad connection.
    const run = () => {
      begin().catch(() => {}); // without it the app works, but not without a connection
    };
    if (document.readyState === 'complete') run();
    else addEventListener('load', run, { once: true, signal });
    return () => end.abort();
  }, []);

  if (!isNew) return null;
  return (
    <div className="note new-version" role="status">
      There is a new version.
      <button className="button" type="button" onClick={loadAgain}>
        Load it
      </button>
    </div>
  );
}
