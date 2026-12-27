'use client';
import { type Key, KEYS } from '../../capture/pad.ts';
import { Icon } from '../../parts/icons.tsx';
import './capture.css';

const LABELS: Partial<Record<Key, string>> = { back: 'Delete', '.': 'Point' };

/** Our own, because an iPhone opens its keyboard only after a tap on a field, and it would cover the camera. */
export function NumberPad({ onKey }: { onKey: (key: Key) => void }) {
  return (
    <div className="pad" role="group" aria-label="Number pad">
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className="pad-key"
          aria-label={LABELS[key]}
          // The field keeps the focus, for whoever types with a real keyboard as well.
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onKey(key)}
        >
          {key === 'back' ? <Icon name="back" /> : key}
        </button>
      ))}
    </div>
  );
}
