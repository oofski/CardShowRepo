import { useSyncExternalStore } from 'react';

import { now } from '../../api/clock.ts';

const MINUTE_MS = 60_000;
function everyFewSeconds(listener: () => void): () => void {
  const timer = setInterval(listener, 5_000);
  return () => clearInterval(timer);
}

/** The time of the API, and again with each new minute: a page that stays open all day says how long the show is still on. */
export function useMinute(): number {
  useSyncExternalStore(
    everyFewSeconds,
    () => Math.floor(now() / MINUTE_MS),
    () => 0,
  );
  return now();
}
