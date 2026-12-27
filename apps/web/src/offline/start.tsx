'use client';
import { useEffect, useEffectEvent, useState } from 'react';

const HOUR = 60 * 60_000;
/** For a browser without a service worker: this tab has loaded the page again already. */
const MARK = 'loaded-again';

/** Somebody has asked for the new version, so nothing holds it up any more. */
let isWanted = false;
/** Another tab has brought the new version. This one still runs the old code. */
let isOld = false;

const findRegistration = async () => navigator.serviceWorker?.getRegistration();

/** The new version, once all of its files are here. */
async function waitForNext(registration: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
  const next = registration.installing;
  if (next === null) return registration.waiting;
  const { promise, resolve } = Promise.withResolvers<ServiceWorker | null>();
  const look = () => {
    if (next.state !== 'installing') resolve(registration.waiting);
  };
  next.addEventListener('statechange', look);
  look(); // it can have ended meanwhile
  return promise;
}

/**
 * For when somebody refuses this version of the app, as the API does with 426 and Supabase with captcha_failed. The page
 * loads again with the new one. false = there is none, or it does not arrive.
 */
export async function loadNewVersion(): Promise<boolean> {
  const registration = await findRegistration();
  if (registration === undefined) {
    if (sessionStorage.getItem(MARK) !== null) return false;
    sessionStorage.setItem(MARK, 'yes');
    location.reload();
    return true;
  }
  const next = await registration.update().then(waitForNext, () => null);
  if (next === null) return false;
  isWanted = true;
  next.postMessage('take over');
  return true;
}

/**
 * Loads the reader of codes for later, so that a hall without Wi-Fi does not matter. For people with a shop only: it is
 * half as large as the whole app.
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
    let hadOne = container.controller !== null;

    /** A new version is here. While nobody looks it takes over, and otherwise the person decides. */
    const offer = () => {
      // The very first one waits for a moment too, and is no news.
      const next = registration?.active ? registration.waiting : null;
      if (!isOld && next === null) return;
      if (document.visibilityState === 'visible' || !mayReload()) setNew(true);
      else if (isOld) location.reload();
      else next?.postMessage('take over');
    };
    const begin = async () => {
      registration = await container.register('/sw.js', { updateViaCache: 'none' });
      signal.throwIfAborted();
      registration.addEventListener(
        'updatefound',
        () => registration?.installing?.addEventListener('statechange', offer, { signal }),
        { signal },
      );
      registration.installing?.addEventListener('statechange', offer, { signal });
      offer();
    };

    container.addEventListener(
      'controllerchange',
      () => {
        // The first one has the files that this page already runs.
        if (!hadOne) {
          hadOne = true;
          return;
        }
        if (isWanted || mayReload()) {
          location.reload();
          return;
        }
        isOld = true;
        setNew(true);
      },
      { signal },
    );
    document.addEventListener(
      'visibilitychange',
      () => {
        offer();
        if (document.visibilityState === 'hidden' || Date.now() - lookedAt < HOUR) return;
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

  const load = () => {
    isWanted = true;
    findRegistration().then(
      (registration) => {
        if (registration?.waiting) registration.waiting.postMessage('take over');
        else location.reload();
      },
      () => location.reload(),
    );
  };
  if (!isNew) return null;
  return (
    <div className="note new-version" role="status">
      There is a new version.
      <button className="button" type="button" onClick={load}>
        Load it
      </button>
    </div>
  );
}
