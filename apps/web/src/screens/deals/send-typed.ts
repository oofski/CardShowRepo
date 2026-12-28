import type { ApiError } from '../../api/call.ts';
import { forgetSignIn, signInFirst, stepFor, type Wish } from '../../auth/steps.ts';
import { useIsHere } from '../../here.ts';
import { toast } from '../../parts/toast.tsx';
import { useWho } from '../../person.tsx';
import { go } from '../../router.tsx';

/**
 * Sends what somebody has typed, and what is missing for that comes first: the sign-in, a name, the code for the second
 * contact. The app can hear only from the API that something is missing, and the phone can close the app while its owner
 * looks for a code. So what they typed is kept as a wish until then, and the page opens its sheet again, see useWish().
 */
export function useSendTyped() {
  const who = useWho();
  const isHere = useIsHere();
  return async (
    wish: Wish,
    send: () => Promise<{ error?: ApiError | undefined } | undefined>,
  ): Promise<void> => {
    if (who.state === 'account' && who.me.verificationLevel > 0) {
      await send();
      return;
    }
    const here = location.pathname + location.search;
    const signIn = signInFirst(here, wish);
    if (who.state === 'nobody' || who.state === 'no_account') {
      go(signIn);
      return;
    }
    const sent = await send();
    if (sent?.error?.code === 'account_required' && isHere.current) go(stepFor('/welcome', here));
    else forgetSignIn();
  };
}

/** After a lost answer the same thing typed again brings what the first one has come to, see unanswered.ts. */
export const tellSent = ({ status }: { status: string }, sent: string, what: string): void =>
  toast(status === 'open' ? sent : `${what} had arrived before. This is how it is now.`);
