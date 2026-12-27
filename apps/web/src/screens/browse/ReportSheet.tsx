'use client';
import { Sheet } from '../../parts/Sheet.tsx';

interface ReportSheetProps {
  about: { itemId: string } | { messageId: string } | { handle: string } | { ratingId: string };
  isOpen: boolean;
  onClose: () => void;
}

/** Tells us about something that is wrong. */
export function ReportSheet({ isOpen, onClose }: ReportSheetProps) {
  return (
    <Sheet title="Report" isOpen={isOpen} onClose={onClose}>
      <p>Not built yet</p>
    </Sheet>
  );
}
