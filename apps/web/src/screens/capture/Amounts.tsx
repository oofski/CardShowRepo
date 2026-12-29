'use client';
import { useEffect, useRef, useState } from 'react';

import { type Key, typeKey } from '../../capture/pad.ts';
import { money, moneyProblem, readMoney } from '../../text/money.ts';
import type { Draft } from './new-item.ts';
import { NumberPad } from './NumberPad.tsx';
import './capture.css';

interface AmountsProps {
  draft: Draft;
  onDraft: (draft: Draft) => void;
  /** Only for the owner, and only when they want to. */
  hasCost: boolean;
  /** The key Enter of a real keyboard. */
  onEnter: () => void;
}

/** The price, and what it has cost, with the number pad below. */
export function Amounts({ draft, onDraft, hasCost, onEnter }: AmountsProps) {
  const [active, setActive] = useState<'price' | 'cost'>('price');
  const first = useRef<HTMLInputElement>(null);
  // For a real keyboard. The one of the phone stays closed (inputMode).
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const fields = [
    { name: 'price', label: 'Price', empty: 'Ask me' },
    ...(hasCost ? [{ name: 'cost', label: 'You paid', empty: '–' } as const] : []),
  ] as const;
  const press = (key: Key) => onDraft({ ...draft, [active]: typeKey(draft[active], key) });
  return (
    <>
      <div className="amounts">
        {fields.map(({ name, label, empty }) => {
          const text = draft[name];
          const isWrong = readMoney(text) === undefined;
          return (
            <label key={name} className="amount" data-on={name === active}>
              <span>{label}</span>
              <input
                ref={name === 'price' ? first : undefined}
                inputMode="none"
                autoComplete="off"
                placeholder={empty}
                value={text === '' ? '' : `$${text}`}
                aria-invalid={isWrong}
                onFocus={() => setActive(name)}
                onChange={(event) =>
                  onDraft({ ...draft, [name]: event.target.value.replaceAll(/[$\s]/g, '') })
                }
                onKeyDown={(event) => {
                  // While it is held it can still be the press that has opened this.
                  if (event.key === 'Enter' && !event.repeat) onEnter();
                }}
              />
              {isWrong && <span className="problem">{moneyProblem(text)}</span>}
            </label>
          );
        })}
      </div>
      <NumberPad onKey={press} />
    </>
  );
}

/** What the last ones cost, for the list below the camera. */
export const askedText = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? 'Ask me' : money(cents);
