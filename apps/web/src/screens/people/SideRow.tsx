import { use } from 'react';

import { Icon } from '../../parts/icons.tsx';
import { nameOf, SideSheetOpener, useIsFixed } from '../../parts/Side.tsx';
import { useSide } from '../../person.tsx';

/** The same as <SideChip>, as a line of a list. This page has no chip on a phone, and no other page needs the line. */
export function SideRow() {
  const side = useSide();
  const isFixed = useIsFixed();
  const setOpen = use(SideSheetOpener);
  if (side === undefined || isFixed) return null;
  return (
    <li className="row">
      <button
        type="button"
        className="row-main"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="row-text">Buying or selling</span>
        <span className={`side ${side}`}>{nameOf(side)}</span>
        <Icon name="next" />
      </button>
    </li>
  );
}
