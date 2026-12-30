import { useSyncExternalStore } from 'react';

export type Install =
  | { state: 'installed' }
  /** The browser can do it: call ask() after a tap. */
  | { state: 'can_ask'; ask: () => Promise<boolean> }
  /** The person has to do it by hand, in this browser. */
  | { state: 'by_hand'; phone: 'iphone' | 'other' }
  /** In the browser of another app. "Open this page in Safari first." */
  | { state: 'elsewhere'; phone: 'iphone' | 'other' };

/** Of Chrome and those who are built on it: https://developer.mozilla.org/docs/Web/API/BeforeInstallPromptEvent */
interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** Where the app is open. `touchPoints`: an iPad says that it is a Mac, and no Mac has a screen to touch. */
export function placeOf(
  userAgent: string,
  touchPoints: number,
): Extract<Install, { phone: string }> {
  const isApple =
    /\b(?:iPhone|iPad|iPod)\b/.test(userAgent) ||
    (/\bMacintosh\b/.test(userAgent) && touchPoints > 1);
  // Only a browser of its own calls itself Safari. A page inside of Instagram does not.
  if (isApple) {
    const isBrowser =
      /\bSafari\//.test(userAgent) && !/\b(?:FBAN|FBAV|Instagram)\b/.test(userAgent);
    return { state: isBrowser ? 'by_hand' : 'elsewhere', phone: 'iphone' };
  }
  return { state: /; wv\)/.test(userAgent) ? 'elsewhere' : 'by_hand', phone: 'other' };
}

/** Whether it was opened from its icon, and not in a browser. */
export const isInstalled = (): boolean =>
  matchMedia('(display-mode: standalone)').matches || Reflect.get(navigator, 'standalone') === true; // only iPhones have it

let present: Install | undefined;
const listeners = new Set<() => void>();
function change(next: Install | undefined): void {
  present = next;
  for (const listener of listeners) listener();
}

const read = (): Install =>
  (present ??= isInstalled()
    ? { state: 'installed' }
    : placeOf(navigator.userAgent, navigator.maxTouchPoints));

// The browser says it once, soon after the page has loaded, and long before somebody opens the page for it.
if (typeof window !== 'undefined') {
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // it would ask by itself, at the first visit
    const offer = event as InstallPrompt;
    const ask = async () => {
      change(undefined); // each one can be used once
      await offer.prompt();
      return (await offer.userChoice).outcome === 'accepted';
    };
    change({ state: 'can_ask', ask });
  });
  addEventListener('appinstalled', () => change({ state: 'installed' }));
}

/** Whether the app is on the home screen, and how it gets there. */
export function useInstall(): Install {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read,
    read,
  );
}
