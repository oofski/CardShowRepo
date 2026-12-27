'use client';
import { useEffect, useEffectEvent, useState } from 'react';

const HOUR = 60 * 60_000;
/** The version that this tab has loaded the page again for. Once for each, or a mistake could go on for ever. */
const MARK = 'loaded-again';

/** The files on the phone are those of the next version already, and this page still runs the old one. */
let isOld = false;

const ownVersion = () =>
  document.querySelector('meta[name=version]')?.getAttribute('content') ?? 'unknown';
const findRegistration = async () => navigator.serviceWorker?.getRegistration();

/** false = that did not help the last time. */
function loadPageAgain(): boolean {
  if (sessionStorage.getItem(MARK) === ownVersion()) return false;
  sessionStorage.setItem(MARK, ownVersion());
  location.reload();
  return true;
}

/** Waits while a service worker is in this state. */
function leaves(worker: ServiceWorker, state: ServiceWorkerState): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const look = () => {
    if (worker.state !== state) resolve();
  };
  worker.addEventListener('statechange', look);
  look();
  return promise;
}

/** The page loads again as soon as the next version has the place of this one. */
function takeOver(next: ServiceWorker): void {
  const load = () => location.reload();
  navigator.serviceWorker.addEventListener('controllerchange', load, { once: true });
  next.postMessage('take over');
}

/**
 * For when somebody refuses this version of the app, as the API does with 426 and Supabase with captcha_failed. The page
 * loads again with the new one. false = there is none, or it does not arrive.
 */
export async function loadNewVersion(): Promise<boolean> {
  if (isOld && loadPageAgain()) return true;
  const registration = await findRegistration();
  if (registration === undefined) return loadPageAgain();
  if (!registration.waiting) {
    try {
      await registration.update();
    } catch {
      return false; // no connection
    }
    if (registration.installing) await leaves(registration.installing, 'installing');
  }
  if (!registration.waiting) return false;
  takeOver(registration.waiting);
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

    /** A new version waits. While nobody looks it takes over, and otherwise the person decides. */
    const offer = () => {
      // The very first one waits for a moment too, and is no news.
      const next = registration?.active ? registration.waiting : null;
      if (!isOld && next === null) return;
      if (document.visibilityState === 'visible' || !mayReload()) setNew(true);
      else if (isOld) loadPageAgain();
      else next?.postMessage('take over');
    };
    /** The new version has taken over, here or in another tab. */
    const follow = () => {
      if (mayReload() && loadPageAgain()) return;
      isOld = true;
      setNew(true);
    };
    const begin = async () => {
      registration = await container.register('/sw.js', { updateViaCache: 'none' });
      signal.throwIfAborted();
      const watch = () =>
        registration?.installing?.addEventListener('statechange', offer, { signal });
      registration.addEventListener('updatefound', watch, { signal });
      watch();
      offer();
      // A version that waited takes over when the app is closed. If it was opened again at once, this page still came
      // from the one before.
      const { controller } = container;
      if (controller === null) return;
      await leaves(controller, 'activating');
      const kept = (await caches.keys()).filter((name) => name.startsWith('app-'));
      if (kept.length > 0 && !kept.includes(`app-${ownVersion()}`)) follow();
    };

    container.addEventListener(
      'controllerchange',
      () => {
        // The first one has the files that this page already runs.
        if (hadOne) follow();
        hadOne = true;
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
