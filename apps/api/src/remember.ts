/**
 * Loads something once for so many minutes. Whoever needs it meanwhile gets the same, or waits for it with the first
 * one. A mistake is not kept: the next one tries again.
 */
export function remember<T>(minutes: number, load: () => Promise<T>): () => Promise<T> {
  let last: Promise<T> | undefined;
  let loadedAt = 0;
  return () => {
    if (last === undefined || Date.now() - loadedAt > minutes * 60_000) {
      const loading = load();
      loading.catch(() => {
        if (last === loading) last = undefined;
      });
      last = loading;
      loadedAt = Date.now();
    }
    return last;
  };
}
