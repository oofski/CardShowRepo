'use client';
import { useEffect, useState } from 'react';

import { loadAgain } from '../src/offline/start.tsx';
import { report } from '../src/report.ts';

/** When a screen breaks. In place of that of Next, whose styles our policy does not allow. */
export default function Broken({ error }: { error: unknown }) {
  const [isBusy, setBusy] = useState(false);
  useEffect(() => report(error), [error]);
  return (
    <main className="empty">
      <h1>This page did not open.</h1>
      <p>What you saved is still there.</p>
      <button
        className="button main"
        type="button"
        aria-busy={isBusy}
        onClick={() => {
          setBusy(true);
          loadAgain();
        }}
      >
        Load again
      </button>
      <a className="button second" href="/cards">
        All cards
      </a>
    </main>
  );
}
