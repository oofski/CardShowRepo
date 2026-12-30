'use client';
import { createContext, use } from 'react';

import { chooseSide, useShop, useSide } from '../person.tsx';
import { go } from '../router.tsx';
import { useServices } from '../services.tsx';
import { firstPage, type Side } from '../side.ts';
import { testing } from '../world.ts';
import { Icon } from './icons.tsx';
import { Sheet } from './Sheet.tsx';
import { toast } from './toast.tsx';

const SIDES: { side: Side; label: string; hint: string; done: string }[] = [
  {
    side: 'buyer',
    label: 'I buy',
    hint: 'Find cards, follow them, make offers',
    done: 'You are buying now.',
  },
  {
    side: 'seller',
    label: 'I sell',
    hint: 'Photograph cards, inventory, booths, sales',
    done: 'You are selling now.',
  },
];
export const nameOf = (side: Side) => (side === 'buyer' ? 'Buyer' : 'Seller');

/**
 * Opens <SideSheet>. The frame of a page has it once for both chips: when somebody turns a tablet, the chip that has
 * opened it goes out of sight, and a sheet beside it would go too, and still lock the page.
 */
export const SideSheetOpener = createContext<(isOpen: boolean) => void>(() => {});

/** The bar of the test world has the side of its people. Only a test buyer with a shop as well can choose here too. */
export function useIsFixed(): boolean {
  const hasShop = useShop() !== undefined;
  const now = testing();
  return now !== undefined && !(hasShop && now.side === 'buyer');
}

/** Whether somebody buys or sells now, in a small spot of colour. A tap changes it. Strangers have none. */
export function SideChip() {
  const side = useSide();
  const isFixed = useIsFixed();
  const setOpen = use(SideSheetOpener);
  if (side === undefined || isFixed) return null;
  return (
    <button
      type="button"
      className="side-chip"
      aria-haspopup="dialog"
      aria-label={`${nameOf(side)}: switch between buying and selling`}
      onClick={() => setOpen(true)}
    >
      <span className={`side ${side}`}>
        {nameOf(side)}
        <Icon name="sides" />
      </span>
    </button>
  );
}

interface SideSheetProps {
  isOpen: boolean;
  onClose: () => void;
}
export function SideSheet({ isOpen, onClose }: SideSheetProps) {
  const { appName } = useServices().app;
  const present = useSide();
  const hasShop = useShop() !== undefined;
  if (present === undefined) return null;
  const change = (side: Side, done: string) => {
    onClose();
    if (side === present) return;
    chooseSide(side, hasShop);
    toast(done);
    go(firstPage(side, hasShop));
  };
  return (
    <Sheet title={`How do you use ${appName} right now?`} isOpen={isOpen} onClose={onClose}>
      <div className="stack tight">
        {SIDES.map(({ side, label, hint, done }) => (
          <button
            key={side}
            type="button"
            className="choice side-choice"
            aria-pressed={side === present}
            onClick={() => change(side, done)}
          >
            <span>
              <b>{label}</b>
              <span className="muted">{hint}</span>
            </span>
            {side === present && <Icon name="check" />}
          </button>
        ))}
      </div>
      <p className="muted">It is one account. You can switch at any time.</p>
    </Sheet>
  );
}
