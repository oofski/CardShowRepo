// The room of the test world on this phone (../world.ts), once somebody uses the app as themselves again. ../tidy.ts loads
// this only when there is one. It imports nothing, for the reason that is in ../parts/Testing.tsx.

const read = (key: string) =>
  JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;

/** The record does not count any more. Whether testing has ended without them, so that they have to hear of it. */
export function hasEnded(): boolean {
  try {
    const { by } = read('testing');
    const { userId = by } = read('session'); // they have signed out, and may be the one who comes back
    return by !== undefined && by === userId && location.hash !== '#own';
  } catch {
    return false; // nothing that we have written
  }
}

const forget = (name: string) =>
  new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name); // the connections of other tabs close by themselves
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('Not deleted'));
  });

/** The names come last, so that the next start goes on when this one breaks. */
export async function forgetRoom(): Promise<void> {
  await Promise.all(['testing-copy', 'testing-waiting'].map(forget));
  for (const storage of [localStorage, sessionStorage]) {
    for (const key of Object.keys(storage)) if (key.startsWith('testing-')) storage.removeItem(key);
  }
}
