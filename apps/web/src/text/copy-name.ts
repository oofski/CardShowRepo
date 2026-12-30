import { money } from './money.ts';

/** What tells one own copy of a card from the next one: "No. 12345678 · 12/25 · you ask $88". */
export const copyName = ({
  certNumber,
  serial,
  priceCents,
}: {
  certNumber: string | null;
  serial: string | null;
  priceCents: number | null;
}): string =>
  [
    certNumber && `No. ${certNumber}`,
    serial,
    priceCents === null ? 'no price' : `you ask ${money(priceCents)}`,
  ]
    .filter(Boolean)
    .join(' · ');
