/**
 * Phones are off by a minute, or by a day. The API is not, and it sends its time with every answer. So does the web server
 * with a page that has something to show before the first answer.
 */
let ahead: number | undefined;

const KEY = 'phone:ahead'; // for this phone and not for a person, see kept.ts
/** A few seconds are the way of an answer, and not a wrong clock. */
const CLOSE_MS = 30_000;

/** Before the API has said something, the last difference that this phone knew is better than none. */
function known(): number {
  if (ahead !== undefined) return ahead;
  try {
    return Number(localStorage.getItem(KEY));
  } catch {
    return 0;
  }
}

/**
 * `date`: the header of an answer. null = this browser may not read it. `askedAt`: when the question went out, by the
 * clock of this phone. Between that and now the phone can have slept for hours, and the answer is from any time in between.
 */
export function noteTime(date: string | null, askedAt: number): void {
  const theirs = date === null ? NaN : Date.parse(date);
  if (Number.isNaN(theirs)) return;
  let next = 0;
  if (askedAt - theirs > CLOSE_MS) next = askedAt - theirs;
  else if (theirs - Date.now() > CLOSE_MS) next = Date.now() - theirs;
  const hasChanged = Math.abs(next - known()) > CLOSE_MS;
  ahead = next;
  if (!hasChanged) return;
  try {
    localStorage.setItem(KEY, String(next));
  } catch {
    // The phone has no room for it, and the answer of the API counts all the same.
  }
}

/** Milliseconds since 1970, as the API counts them. For everything that is compared with a time of the API. */
export const now = (): number => Date.now() - known();

/** By how much this phone takes its clock for wrong. isSure: a server has said its time since the app was opened. */
export const presentClock = () => ({ ahead: known(), isSure: ahead !== undefined });
