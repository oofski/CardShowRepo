'use client';
import { Sheet } from '../../parts/Sheet.tsx';

interface WriteSheetProps {
  /** The card that the message is about. */
  itemId: string;
  /** Typed before the person had to sign in, see takeWish(). */
  text?: string;
  isOpen: boolean;
  onClose: () => void;
}

/** The first message to a seller. When there is a conversation about the card already, it opens that one. */
export function WriteSheet({ isOpen, onClose }: WriteSheetProps) {
  return (
    <Sheet title="Message the seller" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
