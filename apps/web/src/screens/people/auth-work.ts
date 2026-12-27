import { useRef, useState } from 'react';

import { AuthError } from '../../auth/session.ts';
import { useServices } from '../../services.tsx';

/** Asks the sign-in server, one thing at a time: a code is used up by the first request. */
export function useAuthWork() {
  const { auth } = useServices();
  const [error, setError] = useState<AuthError>();
  const [isBusy, setBusy] = useState(false);
  const isRunning = useRef(false);

  /** Whether it worked. When it did not, `error` says why. */
  async function run(work: () => Promise<unknown>): Promise<boolean> {
    if (isRunning.current) return false;
    isRunning.current = true;
    setBusy(true);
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
      setBusy(false);
    }
  }
  /** The page has changed, and the error is not about what stands there now. */
  const forget = () => setError(undefined);
  return { run, isBusy, error, forget };
}
