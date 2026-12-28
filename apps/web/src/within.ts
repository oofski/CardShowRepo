/** Nobody waits for longer for something that the app can do without. */
export const LOOK_MS = 4_000;

/** Rejects after `ms`, for something that may never answer. The work itself goes on. */
export const within = <T>(ms: number, work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('Too slow')), ms);
    }),
  ]);
