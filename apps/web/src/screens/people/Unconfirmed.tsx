'use client';
import { useState } from 'react';

import { Note } from '../../parts/Note.tsx';
import type { Me } from '../../person.tsx';
import { ConfirmSheet } from './ConfirmSheet.tsx';

/** For somebody who has confirmed only one of the two, or nothing at all when nobody lacks anything. */
export function Unconfirmed({ me }: { me: Me }) {
  const [isOpen, setOpen] = useState(false);
  if (me.verificationLevel > 0) return null;
  // This phone keeps neither of them. Until the API answers we know that one is missing, and not which.
  const isKnown = me.phone !== null || me.email !== null;
  const missing = me.phone === null ? 'your phone number' : 'an email address';
  const request = isKnown
    ? `Confirm ${missing} too`
    : 'Your email or your phone number is not confirmed yet. Confirm it';
  return (
    <>
      <Note
        kind="warn"
        text={`${request} to make offers, write messages and sell.`}
        action={{ label: 'Confirm it', onTap: () => setOpen(true) }}
      />
      <ConfirmSheet isOpen={isOpen} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />
    </>
  );
}
