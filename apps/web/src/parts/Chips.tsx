'use client';
import { Link } from '../router.tsx';
import { Icon, type IconName } from './icons.tsx';

export interface Chip {
  label: string;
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
}

/** Small round buttons in a row: filters, sides of a card, grades, or pages that belong together. */
export function Chips({ label, chips, isWrapped = false }: ChipsProps) {
  return (
    <div className={`chips${isWrapped ? ' wrap' : ''}`} role="group" aria-label={label}>
      {chips.map((chip) => {
        const inside = (
          <>
            {chip.icon && <Icon name={chip.icon} />}
            {chip.label}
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
