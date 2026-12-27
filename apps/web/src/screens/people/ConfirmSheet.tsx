'use client';
import { Sheet } from '../../parts/Sheet.tsx';

interface NeedSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** The API knows it by now. What the person wanted to do goes on. */
  onDone: () => void;
}

/** Confirms the second contact of somebody: a phone number, or an email address when they came with a phone number. */
export function ConfirmSheet({ isOpen, onClose }: NeedSheetProps) {
  return (
    <Sheet title="Confirm it is you" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
