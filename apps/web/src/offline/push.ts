import type { Call } from '../api/call.ts';

export type Push =
  /** The API sends none, or this browser cannot show it. Offer nothing. */
  | { state: 'missing' }
  | { state: 'off'; turnOn: () => Promise<void> }
  | { state: 'on'; turnOff: () => Promise<void> }
  /** Only the settings of the phone can change it. */
  | { state: 'refused' };

/** Not built yet. Whether this phone tells about news while the app is closed. */
export function usePush(): Push {
  return MISSING;
}
const MISSING: Push = { state: 'missing' };

/** For a sign-out: takes this phone off the list of the person who is signed in. It may fail. */
export async function dropDevice(_call: Call): Promise<void> {}

/** For a sign-out: this phone gets nothing more, also when nobody could tell the API. */
export async function stopPush(): Promise<void> {}
