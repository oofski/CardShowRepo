'use client';
import { useQueryClient } from '@tanstack/react-query';

import { loadChanged } from '../../api/queries.ts';
import { enterCode } from '../../auth/factors.ts';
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

/** Asks an admin for the code of their authenticator app. */
export function CodeSheet({ isOpen, onClose, onDone }: NeedSheetProps) {
  const setUp = () => {
    onClose();
    go('/admin/code');
  };
  return (
    <Sheet title="Type the code from your authenticator app" isOpen={isOpen} onClose={onClose}>
      <SecondStep onDone={onDone} onSetUp={setUp} />
    </Sheet>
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
