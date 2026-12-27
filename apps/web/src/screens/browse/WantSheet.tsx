'use client';
import type { Answer } from '../../api/call.ts';
import { Sheet } from '../../parts/Sheet.tsx';

interface WantSheetProps {
  /** Left out when the person has to choose it first. */
  card?: Answer<'GET /v1/cards/{cardId}'>;
  /** What somebody has searched for without finding it. */
  words?: string;
  isOpen: boolean;
  onClose: () => void;
}

/** Puts a card on the want list: "Tell me when one is for sale". */
export function WantSheet({ isOpen, onClose }: WantSheetProps) {
  return (
    <Sheet title="Tell me when one is for sale" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
