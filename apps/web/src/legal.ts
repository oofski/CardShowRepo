// Which version of our terms, or of what we do with data, holds. A version is the day from which it holds, such as
// 2027-03-01. For the web server and the app.

/** Noon UTC: then it is that day everywhere in the United States. */
const beginOf = (version: string): number => Date.parse(`${version}T12:00:00Z`);

/** `versions` has the oldest first, as in the settings. */
export const inForce = (versions: readonly string[], at: number): string | undefined =>
  versions.findLast((version) => beginOf(version) <= at);

/** The next one, when there is one already. */
export const announced = (versions: readonly string[], at: number): string | undefined =>
  versions.find((version) => beginOf(version) > at);

const DAY = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** March 1, 2027 */
export const legalDay = (version: string): string => DAY.format(beginOf(version));

/**
 * The version that somebody still has to agree to. `agreed` is the last one that they agreed to, and null for none. It is
 * undefined with an API that knows nothing of terms yet: then nobody is asked.
 */
export function termsToAgree(
  agreed: string | null | undefined,
  versions: readonly string[],
  at: number,
): string | undefined {
  const present = inForce(versions, at);
  if (agreed === undefined || present === undefined) return undefined;
  return agreed !== null && agreed >= present ? undefined : present;
}
