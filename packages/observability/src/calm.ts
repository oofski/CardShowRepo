import { errorChain, errorFacts } from './safe-error.ts';

/** So many equal ones are reported at once, and then one a minute. */
const AT_ONCE = 10;
const MINUTE = 60_000;

/**
 * Reports the same trouble again and again, but not a thousand times: in an outage each request fails, and that
 * would use up what we may report in a month. Two errors are the same when their names and codes are.
 *
 * Only for errors that also go to the log. What a person has to look at, such as money, is reported once, so it
 * never goes through here.
 */
export function calm<Context>(
  report: (error: unknown, context: Context) => void,
): (error: unknown, context: Context) => void {
  const kinds = new Map<string, { left: number; at: number }>();
  return (error, context) => {
    const kind = errorChain(error)
      .map(errorFacts)
      .map(({ type, code }) => `${type} ${code}`)
      .join();
    const now = Date.now();
    const before = kinds.get(kind) ?? { left: AT_ONCE, at: now };
    const left = Math.min(AT_ONCE, before.left + (now - before.at) / MINUTE);
    if (left < 1) return;
    kinds.set(kind, { left: left - 1, at: now });
    report(error, context);
  };
}
