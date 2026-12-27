import { useEffect, useState } from 'react';

import { loadLater } from '../../later.ts';
import { run } from '../../run.ts';

/** Asks for the parts when a page that needs them opens, and gives them as soon as they are here. */
function later<T extends object>(load: () => Promise<T>): () => T | undefined {
  let loaded: T | undefined;
  return function useParts() {
    const [parts, setParts] = useState(loaded);
    useEffect(() => {
      if (parts !== undefined) return;
      run(async () => {
        loaded = await loadLater(load);
        setParts(loaded);
      });
    }, [parts]);
    return parts;
  };
}

// Three pages have these. In a file of their own the phone loads them once, and the pages open sooner.
export const usePhotoParts = later(() => import('./photo-parts.ts'));
export const useStockParts = later(() => import('./stock-parts.ts'));
