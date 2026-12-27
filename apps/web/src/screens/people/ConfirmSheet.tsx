'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { useOwn } from '../../kept.ts';
import { Button } from '../../parts/Button.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import type { Me } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { ByCode, type CodeStep } from './ByCode.tsx';
import type { ContactKind } from './contact.ts';

interface NeedSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** The API knows it by now. What the person wanted to do goes on. */
  onDone: () => void;
}

/** Confirms the second contact of somebody: a phone number, or an email address when they came with a phone number. */
export function ConfirmSheet({ isOpen, onClose, onDone }: NeedSheetProps) {
  return (
    <Sheet title="Confirm it is you" isOpen={isOpen} onClose={onClose}>
      <Missing onDone={onDone} />
    </Sheet>
  );
}

/** What the phone keeps about the person does not say which of the two is there, so the API has to. */
function Missing({ onDone }: { onDone: () => void }) {
  const me = useAnswer('GET /v1/me', {});
  return <Loaded by={me}>{(data) => <Confirm me={data} onDone={onDone} />}</Loaded>;
}

/** As long as a code is worth looking for. */
const KEPT_MS = 30 * 60_000;

function Confirm({ me, onDone }: { me: Me; onDone: () => void }) {
  const { auth } = useServices();
  const [missing] = useState<ContactKind | undefined>(
    me.phone === null ? 'phone' : me.email === null ? 'email' : undefined,
  );
  const [kept, keep] = useOwn<CodeStep>('confirming', {});
  const [openedAt] = useState(Date.now);
  const [isConfirmed, setConfirmed] = useState(missing === undefined);
  // The API asks the sign-in server only then, and the level of the person rises.
  const tell = useSend('GET /v1/me', { refresh: ['GET /v1/me'] });

  const goOn = async () => {
    const { error } = await tell.send({});
    if (error === undefined) onDone();
  };
  if (missing === undefined || isConfirmed) {
    return (
      <>
        <p>This is confirmed.</p>
        <Refused by={tell} onAgain={goOn} />
        <Button kind="main" isBusy={tell.isSending} onTap={goOn}>
          Go on
        </Button>
      </>
    );
  }
  const isOld = openedAt - (kept.sentAt ?? 0) > KEPT_MS;
  return (
    <>
      <p>
        To make offers and write messages, confirm{' '}
        {missing === 'phone' ? 'your phone number' : 'an email address'} too. It keeps out fake
        offers. Nobody else sees it.
      </p>
      <ByCode
        isAdding
        kind={missing}
        step={isOld ? {} : kept}
        onStep={keep}
        send={(to) => auth.addContact(to)}
        confirm={async (to, code) => {
          await auth.confirmContact(to, code);
          keep(undefined);
          setConfirmed(true);
          await goOn();
        }}
      />
    </>
  );
}
