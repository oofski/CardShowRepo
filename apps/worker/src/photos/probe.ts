// Tries to read the keys of the worker, as a photo with an attack in it would. lock.ts starts it.
import { readFileSync } from 'node:fs';

import { KEYS_READABLE } from './lock.ts';

function canRead(processId: number): boolean {
  try {
    return readFileSync(`/proc/${processId}/environ`).length > 0;
  } catch {
    return false;
  }
}

// The first process of a container has the same keys, when it is not the worker itself.
if ([process.ppid, 1].some(canRead)) process.exitCode = KEYS_READABLE;
