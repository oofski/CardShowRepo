'use client';
import { type ReactNode, useId } from 'react';

import type { Option } from './Field.tsx';

interface ChoiceProps<T extends string> {
  /** The question. */
  legend: string;
  value: T | undefined;
  onValue: (value: T) => void;
  options: readonly Option<T>[];
  problem?: string | undefined;
}

/** One of a few, all of them in view, each with a word about what it means. */
export function Choice<T extends string>({
  legend,
  value,
  onValue,
  options,
  problem,
}: ChoiceProps<T>) {
  const name = useId();
  return (
    <fieldset
      className="stack tight"
      data-wrong={problem !== undefined}
      aria-describedby={problem && `${name}-problem`}
    >
      <legend className="legend">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className="choice">
          <input
            type="radio"
            name={name}
            checked={option.value === value}
            onChange={() => onValue(option.value)}
          />
          <span>
            <b>{option.label}</b>
            {option.hint && <span className="muted">{option.hint}</span>}
          </span>
        </label>
      ))}
      {problem && (
        <p className="problem" id={`${name}-problem`}>
          {problem}
        </p>
      )}
    </fieldset>
  );
}

interface TickProps {
  label: string;
  hint?: ReactNode;
  isOn: boolean;
  onChange: (isOn: boolean) => void;
  problem?: string | undefined;
}

/** A box to tick, for something that somebody says before they go on. */
export function Tick({ label, hint, isOn, onChange, problem }: TickProps) {
  const id = useId();
  return (
    <div>
      <label className="choice">
        <input
          type="checkbox"
          checked={isOn}
          aria-invalid={problem !== undefined}
          aria-describedby={problem && id}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          <b>{label}</b>
          {hint && <span className="muted">{hint}</span>}
        </span>
      </label>
      {problem && (
        <p className="problem" id={id}>
          {problem}
        </p>
      )}
    </div>
  );
}

/** On or off, at once and without a button to save it. */
export function Switch({ label, hint, isOn, onChange }: Omit<TickProps, 'problem'>) {
  return (
    <label className="switch">
      <span>
        <b>{label}</b>
        {hint && <span className="muted">{hint}</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={isOn}
        aria-checked={isOn}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
