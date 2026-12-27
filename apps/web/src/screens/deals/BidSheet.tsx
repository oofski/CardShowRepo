'use client';
import type { Answer, Input } from '../../api/call.ts';
import { Sheet } from '../../parts/Sheet.tsx';

interface BidSheetProps {
  /** A card needs a slab: a bid is for exactly one grade. A box has none. */
  about:
    | { cardId: string; slab: NonNullable<Input<'POST /v1/bids'>['body']['slab']> }
    | { sealedProductId: string };
  /** The open bid of this person for the same thing, which the new one replaces. */
  replaces?: Answer<'GET /v1/bids'>['bids'][number];
  isOpen: boolean;
  onClose: () => void;
}

/** Places a bid. Only with payments on. */
export function BidSheet({ isOpen, onClose }: BidSheetProps) {
  return (
    <Sheet title="Place bid" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
