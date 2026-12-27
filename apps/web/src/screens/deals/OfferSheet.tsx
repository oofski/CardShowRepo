'use client';
import type { Answer } from '../../api/call.ts';
import { Sheet } from '../../parts/Sheet.tsx';

interface OfferSheetProps {
  listing: Answer<'GET /v1/listings/{itemId}'>;
  /** Typed before the person had to sign in, see takeWish(). */
  amountCents?: number;
  isOpen: boolean;
  onClose: () => void;
}

/** Makes an offer, and opens its page afterwards. */
export function OfferSheet({ isOpen, onClose }: OfferSheetProps) {
  return (
    <Sheet title="Make offer" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
