'use client';
import { useState } from 'react';

import { Note } from '../../parts/Note.tsx';
import type { Me } from '../../person.tsx';
import { ConfirmSheet } from './ConfirmSheet.tsx';

/** For somebody who has confirmed only one of the two, or nothing at all when nobody lacks anything. */
export function Unconfirmed({ me }: { me: Me }) {
  const [isOpen, setOpen] = useState(false);
  if (me.verificationLevel > 0) return null;
  // Without a connection we know that one is missing, and not which.
  const missing =
    me.phone === null && me.email === null
      ? 'both your email and your phone number'
      : me.phone === null
        ? 'your phone number too'
        : 'an email address too';
  return (
    <>
      <Note
        kind="warn"
        text={`Confirm ${missing} to make offers, write messages and sell.`}
        action={{ label: 'Confirm it', onTap: () => setOpen(true) }}
      />
      <ConfirmSheet isOpen={isOpen} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />
    </>
  );
}
