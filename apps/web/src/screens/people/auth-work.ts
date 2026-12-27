import { useRef, useState } from 'react';

import { AuthError } from '../../auth/session.ts';
import { useServices } from '../../services.tsx';

/** Asks the sign-in server, one thing at a time: a code is used up by the first request. */
export function useAuthWork() {
  const { auth } = useServices();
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
      // Ended on another phone. Asking for a new token ends it here, and the app begins anew.
      if (reason.code === 'session_not_found') {
        await auth.token(auth.read()?.accessToken).catch(() => {});
      }
      return false;
    } finally {
      isRunning.current = false;
      setDoing(undefined);
    }
  }
  /** The page has changed, and the error is not about what stands there now. */
  const forget = () => setError(undefined);
  return { run, doing, error, forget };
}
