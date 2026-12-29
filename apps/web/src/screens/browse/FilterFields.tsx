'use client';
import { SPORTS } from '@app/domain';

import { Switch } from '../../parts/Choice.tsx';
import { Field, MoneyField, Select } from '../../parts/Field.tsx';
import { SPORT_NAMES } from '../../text/card-name.ts';
import type { Filters } from './filters.ts';

// The filters without a button of their own. The sheet of a phone has them, and the place beside the cards on a computer.

/** A hall shares few searches at a time, so not one for each letter. */
export const PAUSE_MS = 500;

interface FilterProps {
  filters: Filters;
  onChange: (next: Filters) => void;
}

export function SportFilter({ filters, onChange }: FilterProps) {
  return (
    <Select
      label="Sport"
      value={filters.sport ?? 'any'}
      onValue={(sport) => onChange({ ...filters, sport: sport === 'any' ? undefined : sport })}
      options={[
        { value: 'any', label: 'All sports' },
        ...SPORTS.map((one) => ({ value: one, label: SPORT_NAMES[one] })),
      ]}
    />
  );
}

export function PricedFilter({ filters, onChange }: FilterProps) {
  return (
    <Switch
      label="With a price"
      hint="Leaves out “Ask me”"
      isOn={filters.priced !== undefined}
      onChange={(isOn) => onChange({ ...filters, priced: isOn ? 'true' : undefined })}
    />
  );
}

/** Only while somebody can pay online. */
export function ShipsFilter({ filters, onChange }: FilterProps) {
  return (
    <Switch
      label="Ships to me"
      isOn={filters.ships !== undefined}
      onChange={(isOn) => onChange({ ...filters, ships: isOn ? 'true' : undefined })}
    />
  );
}

/** What stands in the fields. An amount is undefined when nobody can tell which one that is. */
export interface Typed {
  minPriceCents: number | null | undefined;
  maxPriceCents: number | null | undefined;
  minYear: string;
  maxYear: string;
}
type Name = keyof Typed;
const NAMES = ['minPriceCents', 'maxPriceCents', 'minYear', 'maxYear'] as const;

const YEAR = /^[12]\d{3}$/;
/** An address can say anything, also where an amount belongs. */
const inCents = (value: unknown) => (typeof value === 'number' ? value : null);
const inYear = (year: number | undefined) => (year === undefined ? '' : String(year));

export const typedOf = ({ minPriceCents, maxPriceCents, minYear, maxYear }: Filters): Typed => ({
  minPriceCents: inCents(minPriceCents),
  maxPriceCents: inCents(maxPriceCents),
  minYear: inYear(minYear),
  maxYear: inYear(maxYear),
});

/** The filter for it. null: nobody can read it, so it must not be sent. */
function read(typed: Typed, name: Name): number | undefined | null {
  const value = typed[name];
  if (typeof value !== 'string') return value === undefined ? null : (value ?? undefined);
  if (value === '') return undefined;
  return YEAR.test(value) ? Number(value) : null;
}
export const isReadable = (typed: Typed): boolean =>
  NAMES.every((name) => read(typed, name) !== null);

/** With what is typed. What nobody can read stays as it was. */
export function withTyped(filters: Filters, typed: Typed): Filters {
  const next = { ...filters };
  for (const name of NAMES) {
    const value = read(typed, name);
    if (value !== null) next[name] = value;
  }
  return next;
}

/**
 * What the fields show for other filters. Where those say the same as `before` it stays as somebody has typed it: it can
 * be on its way into the address, or nobody can read it, and then they correct it.
 */
export function typedFor(filters: Filters, before: Filters, typed: Typed): Typed {
  const next = typedOf(filters);
  const pick = <N extends Name>(name: N): Typed[N] =>
    filters[name] === before[name] ? typed[name] : next[name];
  return {
    minPriceCents: pick('minPriceCents'),
    maxPriceCents: pick('maxPriceCents'),
    minYear: pick('minYear'),
    maxYear: pick('maxYear'),
  };
}

interface TypedFiltersProps {
  typed: Typed;
  onTyped: (next: Typed) => void;
  /** Whether to say what is wrong with a year. Nobody is corrected while they type. */
  areYearsSettled: boolean;
  /** The same for an amount. Without it that shows as soon as somebody leaves the field. */
  areAmountsSettled?: boolean;
}

/** Price and year, from and to. */
export function TypedFilters({
  typed,
  onTyped,
  areYearsSettled,
  areAmountsSettled,
}: TypedFiltersProps) {
  const price = (name: 'minPriceCents' | 'maxPriceCents', label: string) => (
    <MoneyField
      label={label}
      cents={typed[name]}
      onCents={(cents) => onTyped({ ...typed, [name]: cents })}
      isSettled={areAmountsSettled}
    />
  );
  const year = (name: 'minYear' | 'maxYear', label: string) => {
    const text = typed[name];
    const isWrong = read(typed, name) === null && (areYearsSettled || text.length === 4);
    return (
      <Field
        label={label}
        inputMode="numeric"
        maxLength={4}
        value={text}
        onValue={(value) => onTyped({ ...typed, [name]: value })}
        problem={isWrong ? 'Write the year as 2024.' : undefined}
      />
    );
  };
  return (
    <>
      <div className="two">
        {price('minPriceCents', 'Price from')}
        {price('maxPriceCents', 'Price to')}
      </div>
      <div className="two">
        {year('minYear', 'Year from')}
        {year('maxYear', 'Year to')}
      </div>
    </>
  );
}
