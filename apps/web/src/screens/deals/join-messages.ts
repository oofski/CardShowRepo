import type { Message } from '../../api/schema.ts';

/**
 * Puts older or newer messages next to the known ones, which have no gap. Whatever would leave one is not taken: the
 * next look asks for everything after the last known one, and brings it.
 */
export function joinMessages(
  known: readonly Message[],
  more: readonly Message[],
): readonly Message[] {
  const [first, last] = [known[0], known.at(-1)];
  if (first === undefined || last === undefined) return more;
  const older = more.filter(({ number }) => number < first.number);
  const newer = more.filter(({ number }) => number > last.number);
  const fitsBefore = older.at(-1)?.number === first.number - 1;
  const fitsAfter = newer[0]?.number === last.number + 1;
  if (!fitsBefore && !fitsAfter) return known;
  return [...(fitsBefore ? older : []), ...known, ...(fitsAfter ? newer : [])];
}
