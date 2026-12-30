'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { forgetAnswers } from '../src/forget-answers.ts';
import { loadAgain } from '../src/offline/start.tsx';
import { report } from '../src/report.ts';

/** Somebody has loaded a broken page again in this tab. When it breaks once more, that alone was not enough. */
const TRIED = 'loaded-again-when-broken';

/** Of src/world.ts, and without it: this page is for when a file of the app is broken. */
const isTesting = () => localStorage.getItem('testing') !== null;
const stopTesting = () => {
  localStorage.removeItem('testing');
  location.replace('/admin');
};

const never = () => () => {};

/** When a screen breaks. In place of that of Next, whose styles our policy does not allow. */
export default function Broken({ error }: { error: unknown }) {
  const [isBusy, setBusy] = useState(false);
  const hasTestWorld = useSyncExternalStore(never, isTesting, () => false);
  useEffect(() => report(error), [error]);
  useEffect(() => {
    // The app is gone from this page, and Next does not know its steps (src/router.tsx). Else Back would only change the
    // address.
    const load = () => location.reload();
    addEventListener('popstate', load);
    return () => removeEventListener('popstate', load);
  }, []);

  const tryAgain = () => {
    if (isBusy) return; // or a second tap would forget the answers before anybody knows that this was not enough
    setBusy(true);
    // Not at once: without a connection nobody brings them back, and a seller needs them.
    if (sessionStorage.getItem(TRIED) !== null) forgetAnswers();
    sessionStorage.setItem(TRIED, 'yes');
    loadAgain();
  };
  return (
    <main className="empty">
      <h1>This page did not open.</h1>
      <p>What you saved is still there.</p>
      <button className="button main" type="button" aria-busy={isBusy} onClick={tryAgain}>
        Load again
      </button>
      <a className="button second" href="/cards">
        All cards
      </a>
      {/* The bar is gone with the app, and a page can break at each start. */}
      {hasTestWorld && (
        <button className="button second" type="button" onClick={stopTesting}>
          Stop testing
        </button>
      )}
    </main>
  );
}
