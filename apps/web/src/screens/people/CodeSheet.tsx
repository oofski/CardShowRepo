'use client';
import { Sheet } from '../../parts/Sheet.tsx';

interface NeedSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** The sign-in has the second factor by now. What the admin wanted to do goes on. */
  onDone: () => void;
}

/** Asks an admin for the code of their authenticator app. */
export function CodeSheet({ isOpen, onClose }: NeedSheetProps) {
  return (
    <Sheet title="Type the code from your authenticator app" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
