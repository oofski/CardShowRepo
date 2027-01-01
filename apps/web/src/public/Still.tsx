import type { Cut } from '../api/schema.ts';
import { formOf, placeOf } from '../parts/Cut.tsx';

export interface StillCard {
  photo: { thumbnail: string; cut?: Cut } | null | undefined;
  /** See numberOf(). */
  number: string | undefined;
}

/** One name for each place that a card has on its picture. Most have the same. */
const placeName = (cut: NonNullable<Cut>): string =>
  `at-${Object.values(placeOf(cut)).join('-').replaceAll('.', '_')}`;
const lengthName = (number: string): string => `long-${number.length}`;

/** A card as <Picture> shows it, for a page of the web server. <StillStyle> has to be on that page too. */
export const Still = ({ photo, number }: StillCard) => (
  <span className="stand">
    {photo ? (
      <span className={photo.cut ? `${formOf(photo.cut)} ${placeName(photo.cut)}` : 'whole'}>
        <img src={photo.thumbnail} alt="" loading="lazy" decoding="async" />
      </span>
    ) : (
      <span className={number ? `none ${lengthName(number)}` : 'none'}>
        {number && <b aria-hidden="true">{number}</b>} <small>No photo yet</small>
      </span>
    )}
  </span>
);

/**
 * What differs from card to card. Our policy lets no element have a style of its own, so the page has one for all of them.
 *
 * @param nonce of the page, see readNonce()
 */
export function StillStyle({
  cards,
  nonce,
}: {
  cards: readonly StillCard[];
  nonce: string | undefined;
}) {
  const rules = new Map<string, Record<string, number>>();
  for (const { photo, number } of cards) {
    if (photo?.cut) rules.set(placeName(photo.cut), placeOf(photo.cut));
    else if (!photo && number) rules.set(lengthName(number), { '--letters': number.length });
  }
  if (rules.size === 0) return null;
  const text = [...rules].map(([name, values]) => {
    const all = Object.entries(values).map(([key, value]) => `${key}:${value}`);
    return `.${name}{${all.join(';')}}`;
  });
  return <style nonce={nonce}>{text.join('')}</style>;
}
