'use client';
import { createContext, use } from 'react';

import { later } from '../later.ts';
import { useSide } from '../person.tsx';
import { useServices } from '../services.tsx';
import type { Side } from '../side.ts';
import { Icon } from './icons.tsx';
import { Loading } from './Loaded.tsx';
import { Sheet } from './Sheet.tsx';

const useChoices = later(() => import('./SideChoices.tsx'));

const NAMES: Record<Side, string> = { buyer: 'Buyer', seller: 'Seller' };

/**
 * Opens <SideSheet>. The frame of a page has it once for both chips: when somebody turns a tablet, the chip that has
 * opened it goes out of sight, and a sheet beside it would go too, and still lock the page.
 */
export const SideSheetOpener = createContext<(isOpen: boolean) => void>(() => {});

/** Whether somebody buys or sells now, in a small spot of colour. A tap changes it. Strangers have none. */
export function SideChip() {
  const side = useSide();
  const setOpen = use(SideSheetOpener);
  if (side === undefined) return null;
  return (
    <button
      type="button"
      className="side-chip"
      aria-haspopup="dialog"
      aria-label={`${NAMES[side]}: switch between buying and selling`}
      onClick={() => setOpen(true)}
    >
      <span className={`side ${side}`}>
        {NAMES[side]}
        <Icon name="sides" />
      </span>
    </button>
  );
}

/** The same as a line of a list, for a page that has no chip on a phone. */
export function SideRow() {
  const side = useSide();
  const setOpen = use(SideSheetOpener);
  if (side === undefined) return null;
  return (
    <li className="row">
      <button
        type="button"
        className="row-main"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span className="row-text">Buying or selling</span>
        <span className={`side ${side}`}>{NAMES[side]}</span>
        <Icon name="next" />
      </button>
    </li>
  );
}

interface SideSheetProps {
  isOpen: boolean;
  onClose: () => void;
}
export function SideSheet({ isOpen, onClose }: SideSheetProps) {
  const { appName } = useServices().app;
  const choices = useChoices(isOpen);
  if (useSide() === undefined) return null;
  return (
    <Sheet title={`How do you use ${appName} right now?`} isOpen={isOpen} onClose={onClose}>
      {choices ? <choices.SideChoices onClose={onClose} /> : <Loading />}
    </Sheet>
  );
}
