const AGAIN_MS = 5_000;

/**
 * Loads a part of the app that the first page does without, `() => import('...')`. A file that does not arrive is asked
 * for again, for as long as it takes: in a hall the connection comes and goes.
 */
export async function loadLater<T>(load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch {
      await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
    }
  }
}
