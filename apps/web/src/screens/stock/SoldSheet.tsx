'use client';
import type { Answer } from '../../api/call.ts';
import type { ItemRef } from '../../offline/entries.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { Sheet } from '../../parts/Sheet.tsx';

/** An own card, also one that this phone has not sent yet. */
export interface Sellable {
  item: ItemRef;
  sellerId: string;
  /** An item, or its title when that is all that is known. */
  name: Badged | string;
  photo: string | null;
  /** The asking price. */
  priceCents: number | null;
}

interface SoldSheetProps {
  sold: Sellable;
  /** The accepted offer, when this is opened from it. Otherwise the sheet looks for one itself. */
  offer?: Answer<'GET /v1/deals'>['deals'][number];
  isOpen: boolean;
  onClose: () => void;
}

/** Says that a card was sold at the table, also without a connection. It always asks, because a sale is final. */
export function SoldSheet({ isOpen, onClose }: SoldSheetProps) {
  return (
    <Sheet title="Sold" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
