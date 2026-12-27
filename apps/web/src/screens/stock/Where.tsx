'use client';
import { now } from '../../api/clock.ts';
import { useCopy } from '../../offline/copy.ts';
import { Select } from '../../parts/Field.tsx';
import { placesOf } from './stock.ts';

/** A show of the list, or none. The name is for the list on this phone. */
export interface Place {
  showId: string | null;
  showName?: string;
}
const NOWHERE = 'nowhere';

/** The show that is on now and where this shop has a table. */
export function usePresentPlace(): Place {
  const { present } = placesOf(useCopy().tables, now());
  return present === undefined ? { showId: null } : { showId: present.id, showName: present.name };
}

/** Where a card was sold. */
export function Where({ value, onValue }: { value: Place; onValue: (place: Place) => void }) {
  const { shows } = placesOf(useCopy().tables, now());
  const names = new Map(shows.map(({ id, name }) => [id, name]));
  // It can have been sold at a show that is over by now.
  if (value.showId !== null) names.set(value.showId, value.showName ?? 'The show');
  return (
    <Select
      label="Where"
      value={value.showId ?? NOWHERE}
      onValue={(showId) => {
        const showName = names.get(showId);
        onValue(showName === undefined ? { showId: null } : { showId, showName });
      }}
      options={[
        ...[...names].map(([id, name]) => ({ value: id, label: name })),
        { value: NOWHERE, label: 'Not at a show' },
      ]}
    />
  );
}
