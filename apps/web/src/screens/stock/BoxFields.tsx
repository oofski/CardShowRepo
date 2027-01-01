'use client';
import { BOX_NAMES, BOX_TYPES, type BoxType, type Sport, SPORTS } from '@app/domain';

import type { AddBody } from '../../offline/entries.ts';
import { Field, Select } from '../../parts/Field.tsx';
import { SPORT_NAMES } from '../../text/card-name.ts';

/** A sealed box as somebody types it. */
export interface BoxDraft {
  sport: Sport | '';
  boxType: BoxType | '';
  year: string;
  brand: string;
  name: string;
}
export const EMPTY_BOX: BoxDraft = { sport: '', boxType: '', year: '', brand: '', name: '' };

/** For the API. undefined: something is missing. */
export function toBox(
  { sport, boxType, ...words }: BoxDraft,
  upc: string | undefined,
): AddBody['sealedProduct'] {
  const isWhole = Object.values(words).every((text) => text.trim() !== '');
  if (sport === '' || boxType === '' || !isWhole) return undefined;
  return { sport, boxType, ...words, ...(upc !== undefined && { upc }) };
}

interface BoxFieldsProps {
  value: BoxDraft;
  onChange: (value: BoxDraft) => void;
  problems: (name: string) => string | undefined;
}

/** Everything that says which box it is. */
export function BoxFields({ value, onChange, problems }: BoxFieldsProps) {
  return (
    <div className="stack">
      <Select
        label="Sport"
        empty="Choose a sport"
        value={value.sport}
        onValue={(sport) => onChange({ ...value, sport })}
        options={SPORTS.map((sport) => ({ value: sport, label: SPORT_NAMES[sport] }))}
        problem={problems('sport')}
      />
      <Select
        label="What kind of box?"
        empty="Choose one"
        value={value.boxType}
        onValue={(boxType) => onChange({ ...value, boxType })}
        options={BOX_TYPES.map((type) => ({ value: type, label: BOX_NAMES[type] }))}
        problem={problems('boxType')}
      />
      <Field
        label="Year"
        isRequired
        hint="2024 or 2024-25"
        value={value.year}
        onValue={(year) => onChange({ ...value, year })}
        problem={problems('year')}
      />
      <Field
        label="Brand"
        isRequired
        hint="Such as Topps or Panini"
        value={value.brand}
        onValue={(brand) => onChange({ ...value, brand })}
        problem={problems('brand')}
      />
      <Field
        label="Name"
        isRequired
        hint="Such as Chrome or Prizm"
        value={value.name}
        onValue={(name) => onChange({ ...value, name })}
        problem={problems('name')}
      />
    </div>
  );
}
