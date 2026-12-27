/** Phones are off by a minute, or by a day. The API is not, and it sends its time with every answer. */
let ahead = 0;

/**
 * `date`: the header of an answer. null = this browser may not read it. `askedAt`: when the question went out, by the
 * clock of this phone. Between that and now the phone can have slept for hours, and the answer is from any time in between.
 */
export function noteTime(date: string | null, askedAt: number): void {
  const theirs = date === null ? NaN : Date.parse(date);
  if (Number.isNaN(theirs)) return;
  // A few seconds are the way of the answer, and not a wrong clock.
  if (askedAt - theirs > 30_000) ahead = askedAt - theirs;
  else if (theirs - Date.now() > 30_000) ahead = Date.now() - theirs;
  else ahead = 0;
}

/** Milliseconds since 1970, as the API counts them. For everything that is compared with a time of the API. */
export const now = (): number => Date.now() - ahead;
