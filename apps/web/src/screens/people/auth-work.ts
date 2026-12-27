import { useRef, useState } from 'react';

import { AuthError } from '../../auth/session.ts';

/** Asks the sign-in server, one thing at a time: a code is used up by the first request. */
export function useAuthWork() {
  const [error, setError] = useState<AuthError>();
  /** What is on its way now, by the name that the page gave it. */
  const [doing, setDoing] = useState<string>();
  const isRunning = useRef(false);

  async function run(name: string, work: () => Promise<unknown>): Promise<boolean> {
    if (isRunning.current) return false;
    isRunning.current = true;
    setDoing(name);
    setError(undefined);
    try {
      await work();
      return true;
    } catch (reason) {
      if (!(reason instanceof AuthError)) throw reason;
      setError(reason);
      return false;
    } finally {
      isRunning.current = false;
      setDoing(undefined);
    }
  }
  return { run, doing, error };
}
