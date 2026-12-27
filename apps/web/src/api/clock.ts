/** Phones are off by a minute, or by a day. The API is not, and it sends its time with every answer. */
let ahead = 0;

/** `date`: the header of an answer. null = this browser may not read it. */
export function noteTime(date: string | null): void {
  const theirs = date === null ? NaN : Date.parse(date);
  if (Number.isNaN(theirs)) return;
  const difference = Date.now() - theirs;
  // A few seconds are the way of the answer, and not a wrong clock.
  ahead = Math.abs(difference) > 30_000 ? difference : 0;
}

/** Milliseconds since 1970, as the API counts them. For everything that is compared with a time of the API. */
export const now = (): number => Date.now() - ahead;
