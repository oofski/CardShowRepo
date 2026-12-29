'use client';
import { type HTMLInputTypeAttribute, type ReactNode, useId, useState } from 'react';

import { moneyProblem, plainMoney, readMoney } from '../text/money.ts';

/** What every field has around it. */
interface Around {
  label: string;
  /** Stays below the field. What has to be known while typing never stands inside of it. */
  hint?: ReactNode;
  /** What is wrong with it, see problemsOf(). */
  problem?: string | undefined;
  /** What somebody else has saved in the meantime. "$400" shows as "Now: $400". */
  now?: string | undefined;
}

type InputProps = { id: string; 'aria-invalid': boolean; 'aria-describedby': string | undefined };

function Labelled({
  label,
  hint,
  problem,
  now,
  isBare = false,
  children,
}: Around & { isBare?: boolean; children: (props: InputProps) => ReactNode }) {
  const id = useId();
  const below = `${id}-below`;
  const isSaid = [hint, problem, now].some((one) => one !== undefined);
  return (
    <div className={isBare ? 'bare' : 'field'}>
      <label className={isBare ? 'sr' : ''} htmlFor={id}>
        {label}
      </label>
      {children({
        id,
        'aria-invalid': problem !== undefined,
        'aria-describedby': isSaid ? below : undefined,
      })}
      <div id={below}>
        {problem !== undefined && <p className="problem">{problem}</p>}
        {now !== undefined && <p className="now">Now: {now}</p>}
        {hint !== undefined && <p className="hint">{hint}</p>}
      </div>
    </div>
  );
}

interface FieldProps extends Around {
  value: string;
  onValue: (value: string) => void;
  type?: HTMLInputTypeAttribute;
  /** 'numeric' for a code or a number, so that the phone shows only digits. */
  inputMode?: 'numeric' | 'decimal' | 'email' | 'tel' | 'text';
  autoComplete?: string;
  autoCapitalize?: 'none' | 'words' | 'characters' | 'sentences';
  /** Several lines. */
  isLong?: boolean;
  isDisabled?: boolean;
  isRequired?: boolean;
  maxLength?: number;
}

/** One line of text, or several. */
export function Field({
  value,
  onValue,
  type = 'text',
  isLong = false,
  isDisabled = false,
  isRequired = false,
  inputMode,
  autoComplete = 'off',
  autoCapitalize,
  maxLength,
  ...around
}: FieldProps) {
  return (
    <Labelled {...around}>
      {(props) => {
        const all = {
          ...props,
          value,
          disabled: isDisabled,
          required: isRequired,
          inputMode,
          autoComplete,
          autoCapitalize,
          maxLength,
          onChange: (event: { target: { value: string } }) => onValue(event.target.value),
        };
        return isLong ? <textarea rows={4} {...all} /> : <input type={type} {...all} />;
      }}
    </Labelled>
  );
}

interface MoneyFieldProps extends Around {
  /** null = empty. undefined = nobody can tell which amount that is, so it must not be sent. */
  cents: number | null | undefined;
  onCents: (cents: number | null | undefined) => void;
  isRequired?: boolean;
  /** Whether to say what is wrong. Without it that shows as soon as somebody leaves the field. */
  isSettled?: boolean | undefined;
}

const inField = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? '' : plainMoney(cents);

/** Dollars, as people type them: 1,250 or $40 or 40.5 */
export function MoneyField({
  cents,
  onCents,
  isRequired = false,
  isSettled,
  problem,
  ...around
}: MoneyFieldProps) {
  const [text, setText] = useState(inField(cents));
  const [isTyping, setTyping] = useState(false);
  // The page can also set it, with a button for the full price.
  const shown = readMoney(text) === cents ? text : inField(cents);
  const isWrong = (isSettled ?? !isTyping) && cents === undefined && shown !== '';
  return (
    <Labelled {...around} problem={isWrong ? moneyProblem(shown) : problem}>
      {(props) => (
        <div className="money">
          <input
            {...props}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            required={isRequired}
            value={shown}
            onChange={(event) => {
              setTyping(true);
              setText(event.target.value);
              onCents(readMoney(event.target.value));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') setTyping(false); // sends the form, and the field keeps the focus
            }}
            onBlur={() => {
              setTyping(false);
              if (cents !== undefined) setText(inField(cents));
            }}
          />
        </div>
      )}
    </Labelled>
  );
}

export interface Option<T extends string> {
  value: T;
  label: string;
  /** Only shown by Choice. */
  hint?: ReactNode;
}

interface SelectProps<T extends string> extends Around {
  value: T | '';
  onValue: (value: T) => void;
  options: readonly Option<T>[];
  /** The first line while nothing is chosen, such as "Choose a sport". */
  empty?: string;
  isDisabled?: boolean;
  /** Without its label, which only a screen reader gets, and as wide as its value. For an order at the top of a list. */
  isBare?: boolean;
}

/** One of many, in the list of the phone. */
export function Select<T extends string>({
  value,
  onValue,
  options,
  empty,
  isDisabled = false,
  isBare = false,
  ...around
}: SelectProps<T>) {
  return (
    <Labelled {...around} isBare={isBare}>
      {(props) => (
        <select
          {...props}
          value={value}
          disabled={isDisabled}
          onChange={(event) => {
            const chosen = options.find((option) => option.value === event.target.value);
            if (chosen !== undefined) onValue(chosen.value);
          }}
        >
          {empty !== undefined && (
            <option value="" disabled>
              {empty}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
  );
}
