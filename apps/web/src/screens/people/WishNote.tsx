'use client';
import { useState } from 'react';

import { readSignIn, type Wish } from '../../auth/steps.ts';
import { Note } from '../../parts/Note.tsx';

/** What somebody wanted to do on the page that they go back to. One that is about another page can be of somebody else. */
export function wishFor(next: string): Wish | undefined {
  const step = readSignIn();
  return step?.next === next ? step.wish : undefined;
}

const TEXTS: Record<Wish['what'], string> = {
  offer: 'Your offer is not sent yet. It is filled in again after this.',
  message: 'Your message is not sent yet. It is filled in again after this.',
  want: 'After this you say which card you look for.',
  follow: 'The heart is set after this.',
};

/** For the steps between a tap and what it was for. */
export function WishNote({ next }: { next: string }) {
  const [wish] = useState(() => wishFor(next));
  return wish && <Note kind="info" text={TEXTS[wish.what]} />;
}
