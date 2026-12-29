'use client';
import { Chips } from '../../parts/Chips.tsx';

/** The way between the two pages on a phone, whose bar has no room for one more. A computer has both in its menu. */
export function PartOfWatching({ here }: { here: '/watching' | '/collection' }) {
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
