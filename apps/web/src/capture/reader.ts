import type { Done, Jobs } from './worker.ts';

/** Reads codes and looks for slabs in a worker of its own. It starts with the first job. */
export interface Reader {
  /** Takes the picture away. Rejects when the reader does not start, such as without its file and a connection. */
  ask: <K extends keyof Jobs>(job: K, input: Jobs[K]['input']) => Promise<Jobs[K]['output']>;
  end: () => void;
}

export function createReader(): Reader {
  let worker: Worker | undefined;
  let count = 0;
  const open = new Map<number, (done: Done | undefined) => void>();

  function end(): void {
    worker?.terminate();
    worker = undefined;
    for (const finish of open.values()) finish(undefined);
    open.clear();
  }
  function start(): Worker {
    const started = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    started.addEventListener('message', ({ data }: MessageEvent<Done>) => {
      open.get(data.id)?.(data);
      open.delete(data.id);
    });
    started.addEventListener('error', end);
    return started;
  }

  return {
    ask: async (job, input) => {
      worker ??= start();
      count += 1;
      const id = count;
      const answer = new Promise<Done | undefined>((resolve) => open.set(id, resolve));
      worker.postMessage({ id, job, ...input }, [input.picture]);
      const done = await answer;
      if (done === undefined || 'problem' in done) throw new Error('The reader did not answer');
      return done.output as never; // the worker answers what it was asked
    },
    end,
  };
}
