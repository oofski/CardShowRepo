import { tablesIn } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import { tableText } from '../../text/place.ts';

type Booth = Pick<
  Answer<'GET /v1/shows/{showId}/booths'>['booths'][number],
  'tableNumber' | 'seller'
>;

/** Whether this is one of its numbers: somebody in front of 215 stands at "214-216". */
function hasNumber({ tableNumber }: Booth, text: string): boolean {
  if (text.trim() === '') return false;
  const [wanted, ...others] = tablesIn(text.trim());
  return (
    wanted !== undefined &&
    others.length === 0 &&
    tablesIn(tableNumber).some(
      ({ prefix, from, to }) => prefix === wanted.prefix && from <= wanted.from && wanted.to <= to,
    )
  );
}

/** A part of the name, or a booth. On the signs of many shows it is a table. */
export function fitsTable(booth: Booth, text: string): boolean {
  const { tableNumber, seller } = booth;
  const words = text.trim().toLowerCase();
  const place = tableNumber === null ? '' : tableText(tableNumber).toLowerCase();
  const names = [
    place.replaceAll('table', 'booth'),
    place.replaceAll('booth', 'table'),
    seller.displayName.toLowerCase(),
    `@${seller.handle}`,
  ];
  return names.some((name) => name.includes(words)) || hasNumber(booth, text);
}

/**
 * The booths of a show that fit what somebody types. `exact`: they stand in front of it. Two shops can share a number, and
 * the one with no other number comes first. `others`: all that only contain it. A number counts in the name of a shop only
 * when no booth has it.
 */
export function findBooths<T extends Booth>(
  booths: readonly T[],
  text: string,
): { exact: T[]; others: T[] } {
  const exact = booths
    .filter((booth) => hasNumber(booth, text))
    .toSorted((a, b) => size(a) - size(b));
  const rest = booths.filter((booth) => !exact.includes(booth));
  const number = text.trim().toLowerCase().replace(FRONT, '');
  if (/\d/.test(number)) {
    const byNumber = rest.filter(({ tableNumber }) => tableNumber?.toLowerCase().includes(number));
    if (exact.length > 0 || byNumber.length > 0) return { exact, others: byNumber };
  }
  return { exact, others: rest.filter((booth) => fitsTable(booth, text)) };
}
/** Words in front of a number that say nothing. */
const FRONT = /^(?:(?:booth|table|number|no)s?\b[\s.:#-]*|#\s*)+/;
/** How many numbers it has. */
const size = ({ tableNumber }: Booth) =>
  tablesIn(tableNumber).reduce((sum, { from, to }) => sum + 1 + to - from, 0);
