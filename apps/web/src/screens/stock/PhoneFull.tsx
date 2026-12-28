'use client';
import { useSyncExternalStore } from 'react';

import { isFull, presentRefused, subscribe } from '../../offline/store.ts';
import { Note } from '../../parts/Note.tsx';

/** No browser says how much room a phone has. So this shows as soon as the app could not write something down. */
export function PhoneFull() {
  return (
    useSyncExternalStore(subscribe, isFull, () => false) && (
      <Note
        kind="warn"
        text="This phone cannot keep anything new. It may be full. What waits still goes out. Delete old videos, for example, to make room."
      />
    )
  );
}

/** The entries that this phone did not take as the person wanted them, by id. */
export const useRefused = (): ReadonlySet<string> | undefined =>
  useSyncExternalStore(subscribe, presentRefused, () => undefined);

/** The same next to the buttons of an entry. The top of a long page can be out of sight. */
export function NotKept({ id }: { id: string }) {
  return useRefused()?.has(id) && <PhoneFull />;
}
/** For what somebody has typed. The old one goes out as soon as they close it. */
export function ChangeNotKept({ id }: { id: string }) {
  return (
    useRefused()?.has(id) && (
      <>
        <Note
          kind="bad"
          text="This phone could not keep the change, so it stays as it was. Write it down, or try again."
        />
        <PhoneFull />
      </>
    )
  );
}
