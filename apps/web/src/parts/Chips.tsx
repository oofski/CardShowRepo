'use client';
import { Link } from '../router.tsx';
import { Icon, type IconName } from './icons.tsx';

export interface Chip {
  label: string;
  /** Beside it in lighter letters, such as a price. */
  detail?: string | undefined;
  icon?: IconName;
  /** Left out for a button that only opens something, such as Filters. */
  isOn?: boolean;
  onTap?: () => void;
  /** For pages that belong together, such as Pending and Sales. */
  href?: string;
}

interface ChipsProps {
  /** For a screen reader: what they are about. */
  label: string;
  chips: readonly Chip[];
  /** On several lines, and not one that moves sideways. */
  isWrapped?: boolean;
  /** One of a few words is always chosen: they are plain words, and the chosen one is blue. */
  isPlain?: boolean;
}

/** Small round buttons in a row: filters, sides of a card, grades, or pages that belong together. */
export function Chips({ label, chips, isWrapped = false, isPlain = false }: ChipsProps) {
  const className = `chips${isWrapped ? ' wrap' : ''}${isPlain ? ' plain' : ''}`;
  return (
    <div className={className} role="group" aria-label={label}>
      {chips.map((chip) => {
        const inside = (
          <>
            {chip.icon && <Icon name={chip.icon} />}
            {chip.label}
            {chip.detail !== undefined && <span className="detail"> {chip.detail}</span>}
          </>
        );
        if (chip.href !== undefined) {
          return (
            <Link
              key={chip.label}
              className="chip"
              href={chip.href}
              aria-current={chip.isOn ? 'page' : undefined}
            >
              {inside}
            </Link>
          );
        }
        return (
          <button
            key={chip.label}
            type="button"
            className="chip"
            aria-pressed={chip.isOn}
            onClick={chip.onTap}
          >
            {inside}
          </button>
        );
      })}
    </div>
  );
}
