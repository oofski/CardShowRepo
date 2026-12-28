import { tablesIn } from '@app/domain';

import type { Answer } from '../../api/call.ts';
import { tableText } from '../../text/place.ts';

type Booth = Answer<'GET /v1/shows/{showId}/booths'>['booths'][number];

/** A part of the name, or a table: somebody in front of 215 finds "214-216". */
export function fitsTable(
  { tableNumber, seller }: Pick<Booth, 'tableNumber' | 'seller'>,
  text: string,
): boolean {
  const words = text.trim().toLowerCase();
  const names = [
    tableNumber === null ? '' : tableText(tableNumber),
    seller.displayName,
    `@${seller.handle}`,
  ];
  if (names.some((name) => name.toLowerCase().includes(words))) return true;
  const [wanted, ...others] = tablesIn(words);
  return (
    wanted !== undefined &&
    others.length === 0 &&
    tablesIn(tableNumber).some(
      ({ prefix, from, to }) => prefix === wanted.prefix && from <= wanted.from && wanted.to <= to,
    )
  );
}
