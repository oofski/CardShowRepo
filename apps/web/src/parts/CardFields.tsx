'use client';
import { type Sport, SPORTS } from '@app/domain';

import type { Input } from '../api/call.ts';
import { SPORT_NAMES } from '../text/card-name.ts';
import { Tick } from './Choice.tsx';
import { Field, Select } from './Field.tsx';

type Card = NonNullable<Input<'POST /v1/items'>['body']['card']>;

/** A card as somebody types it. Empty is empty, and toCard() leaves it out. */
export interface CardDraft {
  sport: Sport | '';
  player: string;
  year: string;
  brand: string;
  setName: string;
  cardNumber: string;
  insertName: string;
  parallel: string;
  variation: string;
  makerCode: string;
  isRookie: boolean;
  isAutograph: boolean;
}

export const EMPTY_CARD: CardDraft = {
  sport: '',
  player: '',
  year: '',
  brand: '',
  setName: '',
  cardNumber: '',
  insertName: '',
  parallel: '',
  variation: '',
  makerCode: '',
  isRookie: false,
  isAutograph: false,
};

/** For the API. undefined: something is missing that every card has. */
export function toCard(draft: CardDraft): Card | undefined {
  const { sport, isRookie, isAutograph, player, year, brand, setName, ...others } = draft;
  const needed = { player, year, brand, setName };
  if (sport === '' || Object.values(needed).some((text) => text.trim() === '')) return undefined;
  const typed = Object.entries(others).filter(([, text]) => text.trim() !== '');
  return {
    sport,
    ...needed,
    ...Object.fromEntries(typed),
    // A box that nobody has ticked says nothing.
    ...(isRookie && { isRookie }),
    ...(isAutograph && { isAutograph }),
  };
}

type TextName = Exclude<keyof CardDraft, 'sport' | 'isRookie' | 'isAutograph'>;
const FIELDS: { name: TextName; label: string; hint?: string; isRequired?: boolean }[] = [
  { name: 'player', label: 'Player', isRequired: true },
  { name: 'year', label: 'Year', hint: '2024 or 2024-25', isRequired: true },
  { name: 'brand', label: 'Brand', hint: 'Such as Topps or Panini', isRequired: true },
  { name: 'setName', label: 'Set', hint: 'Such as Chrome or Prizm', isRequired: true },
  { name: 'cardNumber', label: 'Card number', hint: 'Empty when it has none' },
  { name: 'parallel', label: 'Parallel', hint: 'Such as Silver or Gold Refractor' },
  { name: 'insertName', label: 'Insert', hint: 'Empty for the base set' },
  { name: 'variation', label: 'Variation', hint: 'Such as Image Variation' },
  { name: 'makerCode', label: 'Code on the back', hint: 'Only Topps: CMP and 6 numbers' },
];

interface CardFieldsProps {
  value: CardDraft;
  onChange: (value: CardDraft) => void;
  /** With the name of a field, such as 'player'. See problemsOf(). */
  problems?: (name: string) => string | undefined;
  /** What somebody else has saved in this field in the meantime. */
  now?: (name: keyof CardDraft) => string | undefined;
  /** Only what says which card it is. A want list knows nothing else. */
  isForWant?: boolean;
}

/** Everything that says which card it is. */
export function CardFields({
  value,
  onChange,
  problems = () => undefined,
  now = () => undefined,
  isForWant = false,
}: CardFieldsProps) {
  const fields = isForWant ? FIELDS.filter(({ name }) => name !== 'makerCode') : FIELDS;
  return (
    <div className="stack">
      <Select
        label="Sport"
        empty="Choose a sport"
        value={value.sport}
        onValue={(sport) => onChange({ ...value, sport })}
        options={SPORTS.map((sport) => ({ value: sport, label: SPORT_NAMES[sport] }))}
        problem={problems('sport')}
        now={now('sport')}
      />
      {fields.map(({ name, ...rest }) => (
        <Field
          key={name}
          {...rest}
          autoCapitalize="words"
          value={value[name]}
          onValue={(text) => onChange({ ...value, [name]: text })}
          problem={problems(name)}
          now={now(name)}
        />
      ))}
      {!isForWant && (
        <>
          <Tick
            label="Rookie card"
            hint="It has the letters RC"
            isOn={value.isRookie}
            onChange={(isRookie) => onChange({ ...value, isRookie })}
          />
          <Tick
            label="Autograph"
            hint="Signed by hand, and sold like that by the maker"
            isOn={value.isAutograph}
            onChange={(isAutograph) => onChange({ ...value, isAutograph })}
          />
        </>
      )}
    </div>
  );
}
