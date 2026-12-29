'use client';
import { Chips } from '../../parts/Chips.tsx';
import { useSide } from '../../person.tsx';

/** The way between the two pages on a phone. A computer has both in its menu, and so has the bar of whoever buys. */
export function PartOfWatching({ here }: { here: '/watching' | '/collection' }) {
  if (useSide() === 'buyer') return null;
  return (
    <div className="only-narrow">
      <Chips
        label="Watching and my collection"
        chips={[
          { label: 'Watching', href: '/watching', isOn: here === '/watching' },
          { label: 'My collection', href: '/collection', isOn: here === '/collection' },
        ]}
      />
    </div>
  );
}
