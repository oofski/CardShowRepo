'use client';
import { now } from '../../api/clock.ts';
import { useCopy } from '../../offline/copy.ts';
import type { SaleEntry } from '../../offline/entries.ts';
import { Select } from '../../parts/Field.tsx';
import { showDays } from '../../text/times.ts';
import { placesOf } from './stock.ts';

/** A show of the list, or none. The name is for the list on this phone. */
export interface Place {
  showId: string | null;
  showName?: string;
}
const NOWHERE = 'nowhere';
export const placeOf = ({ body: { showId }, showName }: SaleEntry): Place => ({
  showId,
  ...(showName !== undefined && { showName }),
});

/**
 * The show that is on now and where this shop has a table. Undefined when one has ended lately: then only the seller knows
 * whether the card was sold there, and nobody can correct it afterwards.
 */
export function usePresentPlace(): Place | undefined {
  const { present, isOneOver } = placesOf(useCopy().tables, now());
  if (present !== undefined) return { showId: present.id, showName: present.name };
  return isOneOver ? undefined : { showId: null };
}

/** Where a card was sold. */
export function Where({
  value,
  onValue,
}: {
  value: Place | undefined;
  onValue: (place: Place) => void;
}) {
  const { shows, present } = placesOf(useCopy().tables, now());
  // A show that comes every week has the same name each time.
  const options = shows.map(({ id, name, days }) => ({
    value: id,
    label: id === present?.id ? name : `${name}, ${showDays(days)}`,
  }));
  // It can have been sold at a show that has left the list by now.
  if (value?.showId && !shows.some(({ id }) => id === value.showId)) {
    options.push({ value: value.showId, label: value.showName ?? 'The show' });
  }
  return (
    <Select
      label="Where"
      {...(value === undefined && { empty: 'Choose where it was' })}
      value={value === undefined ? '' : (value.showId ?? NOWHERE)}
      onValue={(showId) => {
        const show = shows.find(({ id }) => id === showId);
        if (show) onValue({ showId, showName: show.name });
        else if (showId === NOWHERE) onValue({ showId: null });
      }}
      options={[...options, { value: NOWHERE, label: 'Not at a show' }]}
    />
  );
}
