import type { CSSProperties, ReactNode } from 'react';

import type { Cut } from '../api/schema.ts';

/**
 * The form in which a photo stands on a page (D82). The file of a studio picture has a ground around the card, and only the
 * card of it shows, with its own round corners. So the place has its form before the file is there. A whole photo shows as it
 * is. An answer that the phone has kept from before says nothing, and then the photo is a whole one too.
 */
export const formOf = (cut: Cut | undefined): string => {
  if (!cut) return 'whole';
  if (cut.shape === 'slab') return 'cut';
  return cut.aspect > 1 ? 'cut wide' : 'cut raw';
};

/** What the style of .cut has to know about this one. */
export const placeOf = (cut: NonNullable<Cut>) => ({
  '--x': cut.left,
  '--y': cut.top,
  '--w': cut.width,
  '--h': cut.height,
  '--a': cut.aspect,
  '--r': cut.radius,
});

export const CutOut = ({ cut, children }: { cut: Cut | undefined; children: ReactNode }) => (
  <span className={formOf(cut)} {...(cut && { style: placeOf(cut) as CSSProperties })}>
    {children}
  </span>
);
