export const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back'] as const;
export type Key = (typeof KEYS)[number];

/** More digits than that are the number of a slab, and no price. */
const MOST_DIGITS = 7;

/** An amount in dollars after one more key of the number pad. A key that makes no sense changes nothing. */
export function typeKey(text: string, key: Key): string {
  if (key === 'back') return text.slice(0, -1);
  const [dollars = '', cents] = text.split('.');
  if (key === '.') return cents === undefined ? `${dollars || '0'}.` : text;
  if (cents !== undefined) return cents.length < 2 ? text + key : text;
  if (dollars === '0') return key;
  return dollars.length < MOST_DIGITS ? text + key : text;
}
