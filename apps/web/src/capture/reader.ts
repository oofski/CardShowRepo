import { useEffect, useState } from 'react';

import type { Done, Jobs } from './worker.ts';

/** Reads codes and looks for slabs in a worker of its own. It starts with the first job. */
export interface Reader {
  /**
   * Takes the pictures away. Rejects when the reader does not start, such as without its file and a connection, and when
   * the page was left meanwhile.
   */
  ask: <K extends keyof Jobs>(job: K, input: Jobs[K]['input']) => Promise<Jobs[K]['output']>;
}

const numbers = new WeakMap<Blob, number>();
let last = 0;
/** The same number for the same photo, so that the reader knows it again. */
export function numberOf(file: Blob): number {
  const number = numbers.get(file) ?? (last += 1);
  numbers.set(file, number);
  return number;
}

/** A reader for as long as the part that calls this is on the page. */
export function useReader(): Reader {
  const [reader] = useState(createReader);
  useEffect(() => reader.begin(), [reader]);
  return reader;
}

function createReader() {
  let worker: Worker | undefined;
  let isHere = false;
  let count = 0;
  const open = new Map<number, (done: Done | undefined) => void>();

  function end(): void {
    worker?.terminate();
    worker = undefined;
    for (const finish of open.values()) finish(undefined);
    open.clear();
  }
  function start(): Worker {
    // Never on the web server. Without the question the build copies the source of the worker for it, and phones load that.
    if (typeof window !== 'undefined') {
      const started = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      started.addEventListener('message', ({ data }: MessageEvent<Done>) => {
        open.get(data.id)?.(data);
        open.delete(data.id);
      });
      started.addEventListener('error', end);
      return started;
    }
    throw new Error('Only in a browser');
  }

  const reader: Reader = {
    ask: async (job, input) => {
      // Whoever still had a picture for it would start it again, and then nobody ends it.
      if (!isHere) throw new Error('The page was left');
      worker ??= start();
      count += 1;
      const id = count;
      const answer = new Promise<Done | undefined>((resolve) => open.set(id, resolve));
      const pictures = Object.values(input).filter((one) => one instanceof ImageBitmap);
      worker.postMessage({ id, job, ...input }, pictures);
      const done = await answer;
      if (done === undefined || 'problem' in done) throw new Error('The reader did not answer');
      return done.output as never; // the worker answers what it was asked
    },
  };
  const begin = () => {
    isHere = true;
    return () => {
      isHere = false;
      end();
    };
  };
  return { ...reader, begin };
}
