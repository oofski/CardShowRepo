'use client';
import { useIsFull } from '../../offline/waiting.ts';
import { Note } from '../../parts/Note.tsx';

/** No browser says how much room a phone has. So this shows as soon as the app could not write something down. */
export function PhoneFull() {
  return (
    useIsFull() && (
      <Note
        kind="warn"
        text="This phone is full. What waits still goes out, but it cannot keep anything new. Delete old videos, for example, to make room."
      />
    )
  );
}
