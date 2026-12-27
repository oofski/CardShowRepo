'use client';
import { useEffect } from 'react';

import { report } from '../src/report.ts';

/** When a screen breaks. In place of that of Next, whose styles our policy does not allow. */
export default function Broken({ error }: { error: unknown }) {
  useEffect(() => report(error), [error]);
  return (
    <main className="empty">
      <h1>This page did not open.</h1>
      <p>What you saved is still there.</p>
      <button className="button main" type="button" onClick={() => location.reload()}>
        Load again
      </button>
    </main>
  );
}
