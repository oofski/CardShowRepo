'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { loadChanged } from '../../api/queries.ts';
import { countFactors, enterCode } from '../../auth/factors.ts';
import { Button } from '../../parts/Button.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { run } from '../../run.ts';
import { useServices } from '../../services.tsx';
import { useAuthWork } from './auth-work.ts';
import { CodeField } from './CodeField.tsx';

interface NeedSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** The sign-in has the second factor by now. What the admin wanted to do goes on. */
  onDone: () => void;
}

/** For whoever has no app for codes yet. */
export const WHY_SECOND_STEP =
  'You decide about other people here. So you also type a code from an authenticator app when you sign in, such as ' +
  'Google Authenticator or 1Password. Install one first.';

/** Asks an admin for the code of their authenticator app. Somebody new on the team has none, and sets one up first. */
export function CodeSheet({ isOpen, onClose, onDone }: NeedSheetProps) {
  const { auth } = useServices();
  const [hasNone, setNone] = useState(false);
  useEffect(() => {
    // Nobody waits for it: most have one, and can type the code meanwhile. Without an answer the field stays.
    countFactors(auth).then(
      (phones) => setNone(phones === 0),
      () => {},
    );
  }, [auth]);
  const setUp = () => {
    onClose();
    go('/admin/code');
  };
  const title = hasNone ? 'Set up your second step' : 'Type the code from your authenticator app';
  return (
    <Sheet title={title} isOpen={isOpen} onClose={onClose}>
      {hasNone ? <NoneYet onSetUp={setUp} /> : <SecondStep onDone={onDone} onSetUp={setUp} />}
    </Sheet>
  );
}

function NoneYet({ onSetUp }: { onSetUp: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  // The field for the code had the focus, and is gone with it.
  useEffect(() => place.current?.querySelector('button')?.focus(), []);
  return (
    <div ref={place} className="stack">
      <p>{WHY_SECOND_STEP}</p>
      <Button kind="main" onTap={onSetUp}>
        Set it up
      </Button>
    </div>
  );
}

/** `onSetUp`: for whoever has no such app yet. */
export function SecondStep({ onDone, onSetUp }: { onDone: () => void; onSetUp?: () => void }) {
  const { auth } = useServices();
  const queries = useQueryClient();
  const work = useAuthWork();
  const send = async (code: string) => {
    if (!(await work.run(() => enterCode(auth, code)))) return;
    run(() => loadChanged(queries, ['GET /v1/me']));
    onDone();
  };
  return (
    <>
      <CodeField error={work.error} isBusy={work.isBusy} onCode={send} />
      {onSetUp && work.error?.code === 'mfa_factor_not_found' && (
        <Button onTap={onSetUp}>Set it up</Button>
      )}
    </>
  );
}
