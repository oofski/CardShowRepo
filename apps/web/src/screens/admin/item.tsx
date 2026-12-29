'use client';
import { useState } from 'react';

import type { AdminItem } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { AboutItem } from './AboutItem.tsx';
import { AboutPerson } from './AboutPerson.tsx';
import { DECIDED_ABOUT, useRemovalEffect } from './decisions.ts';
import { OutcomeForm, TellForm, type Words } from './Tell.tsx';

export default function Item({ id }: { id: string }) {
  const item = useAnswer('GET /v1/admin/items/{itemId}', { path: { itemId: id } });
  return (
    <Frame title="Card of a seller" back="/admin">
      <div className="narrow stack">
        <Loaded by={item} shapes="page">
          {(data) => (
            <>
              <section className="panel">
                <AboutPerson person={data.owner} />
              </section>
              <AboutItem item={data} sameCert={data.sameCert} onBroken={item.reload} />
              <Decide item={data} />
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

function Decide({ item }: { item: AdminItem }) {
  const [isOpen, setOpen] = useState(false);
  const close = () => setOpen(false);
  const act = item.removal === null ? 'Take it down' : 'Put it back';
  const Act = item.removal === null ? TakeDown : PutBack;
  return (
    <>
      <Button kind="second" needsConnection onTap={() => setOpen(true)}>
        {act}
      </Button>
      <Sheet title={act} isOpen={isOpen} onClose={close}>
        <Act item={item} act={act} onDone={close} />
      </Sheet>
    </>
  );
}

interface ActProps {
  item: AdminItem;
  /** What the button says. */
  act: string;
  onDone: () => void;
}

function TakeDown({ item: { id: itemId, owner }, act, onDone }: ActProps) {
  const effect = useRemovalEffect();
  const remove = useSend('POST /v1/admin/items/{itemId}/removal', { refresh: DECIDED_ABOUT });
  async function send(words: Words) {
    const { error } = await remove.send({ path: { itemId }, body: words });
    if (error !== undefined) return;
    toast('It is down.');
    onDone();
  }
  return (
    <TellForm
      act={act}
      effect={effect}
      kind="item_removed"
      subject="item"
      handle={owner.handle}
      by={remove}
      onSend={send}
    />
  );
}

function PutBack({ item: { id: itemId, owner }, act, onDone }: ActProps) {
  const putBack = useSend('DELETE /v1/admin/items/{itemId}/removal', { refresh: DECIDED_ABOUT });
  async function send(note: string) {
    const { error } = await putBack.send({ path: { itemId }, body: { note } });
    // The first try has done it, and its answer got lost.
    if (error !== undefined && error.code !== 'not_removed') return;
    toast('It is back. Nobody can buy it before the seller shows it again.');
    onDone();
  }
  return (
    <OutcomeForm
      act={act}
      effect="The seller can show the card again. Until then nobody can buy it. A collection that has it shows it again at once."
      kind="item_removed"
      isKept={false}
      handle={owner.handle}
      by={putBack}
      onSend={send}
    />
  );
}
