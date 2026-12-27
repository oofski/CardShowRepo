export type Install =
  | { state: 'installed' }
  /** The browser can do it: call ask() after a tap. */
  | { state: 'can_ask'; ask: () => Promise<boolean> }
  /** The person has to do it by hand, in this browser. */
  | { state: 'by_hand'; phone: 'iphone' | 'other' }
  /** In the browser of another app. "Open this page in Safari first." */
  | { state: 'elsewhere' };

/** Not built yet. Whether the app is on the home screen, and how it gets there. */
export function useInstall(): Install {
  return BY_HAND;
}
const BY_HAND: Install = { state: 'by_hand', phone: 'other' };
