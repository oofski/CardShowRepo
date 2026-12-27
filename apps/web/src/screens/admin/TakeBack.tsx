'use client';
import { useState } from 'react';

import type { Notice } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { DECIDED_ABOUT } from './decisions.ts';
import { OutcomeForm } from './Tell.tsx';

interface TakeBackProps {
  noticeId: string;
  kind: Notice['kind'];
  /** Who reads it. */
  handle: string;
  act: string;
  effect: string;
  /** Left out where it is taken back. */
  isKept?: boolean;
}

/** Ends what we have told somebody: it is taken back, or stays after their answer. */
export function TakeBack(props: TakeBackProps) {
  const { act } = props;
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Button kind="second" needsConnection onTap={() => setOpen(true)}>
        {act}
      </Button>
      <Sheet title={act} isOpen={isOpen} onClose={close}>
        <Decide {...props} onDone={close} />
      </Sheet>
    </>
  );
}

function Decide({
  noticeId,
  isKept = false,
  onDone,
  ...rest
}: TakeBackProps & { onDone: () => void }) {
  const decide = useSend('POST /v1/admin/notices/{noticeId}/decision', { refresh: DECIDED_ABOUT });
  const decision = isKept ? 'keep' : 'withdraw';
  async function send(note: string) {
    const { error } = await decide.send({ path: { noticeId }, body: { decision, note } });
    if (error !== undefined) return;
    toast('Done.');
    onDone();
  }
  return <OutcomeForm {...rest} isKept={isKept} by={decide} onSend={send} />;
}
