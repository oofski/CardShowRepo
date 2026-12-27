'use client';

/** Not built yet. Loads the app again with a newer version. false = there is none. */
export async function loadNewVersion(): Promise<boolean> {
  return false;
}

/** Not built yet. Loads a page again that is broken, with a newer version when there is one. */
export function loadAgain(): void {
  location.reload();
}

/** Not built yet. Loads the reader of codes for later. */
export function keepReader(): void {}

/** Not built yet. Keeps the app on the phone, and brings a new version when nothing would be lost. */
export function Start(_props: { canReload: () => boolean }) {
  return null;
}
