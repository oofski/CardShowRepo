'use client';
import { useSyncExternalStore } from 'react';

import { Icon } from './icons.tsx';

let shown: { text: string; timer: ReturnType<typeof setTimeout> } | undefined;
const listeners = new Set<() => void>();
function change(next: typeof shown): void {
  clearTimeout(shown?.timer);
  shown = next;
  for (const listener of listeners) listener();
}

/** Says for a few seconds that something has worked. What did not work stays on the page, see Note and Refused. */
export function toast(text: string): void {
  change({ text, timer: setTimeout(() => change(undefined), 5_000) });
}

/** Shows it. It is on the page once, and before there is a text, or no screen reader would say it. */
export function Toasts() {
  const present = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
    () => undefined,
  );
  return (
    <div className="toasts" role="status">
      {present && (
        <p className="toast">
          <Icon name="check" />
          {present.text}
        </p>
      )}
    </div>
  );
}
