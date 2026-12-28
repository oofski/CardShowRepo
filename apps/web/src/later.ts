import { useEffect, useState } from 'react';

import { run } from './run.ts';

const AGAIN_MS = 5_000;
/** The page that somebody looks at comes first. Then what they may open next. */
export const NEXT_AFTER_MS = 3_000;

/**
 * Loads a part of the app that the first page does without, `() => import('...')`. A file that does not arrive is asked
 * for again, for as long as it takes: in a hall the connection comes and goes.
 */
export async function loadLater<T>(load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
    }
  }
}

/**
 * The same as a hook, which gives the part as soon as it is here. A part that is not needed yet arrives by itself a little
 * later, so that it is there when somebody taps.
 */
export function later<T extends object>(
  load: () => Promise<T>,
): (isNeeded?: boolean) => T | undefined {
  let loaded: T | undefined;
  return function usePart(isNeeded = true) {
    const [part, setPart] = useState(loaded);
    useEffect(() => {
      if (part !== undefined) return;
      const get = () =>
        run(async () => {
          loaded = await loadLater(load);
          setPart(loaded);
        });
      if (isNeeded) {
        get();
        return;
      }
      const timer = setTimeout(get, NEXT_AFTER_MS);
      return () => clearTimeout(timer);
    }, [part, isNeeded]);
    return part;
  };
}
