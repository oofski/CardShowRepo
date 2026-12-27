'use client';
import { useState } from 'react';

import type { AddBody } from '../../offline/entries.ts';
import { Button } from '../../parts/Button.tsx';
import { Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { BoxFields, EMPTY_BOX, toBox } from '../stock/BoxFields.tsx';
import type { Box } from './use-box.ts';

/** Nobody has more of the same on a table. */
const MOST = 50;
const COUNTS = Array.from({ length: MOST }, (_, index) => String(index + 1));

interface BoxPartProps {
  box: Box;
  upc: string;
  count: number;
  onCount: (count: number) => void;
  /** Somebody has written what it is. */
  onWritten: (product: NonNullable<AddBody['sealedProduct']>) => void;
}

/** Which box it is, and how many of them there are. */
export function BoxPart({ box, upc, count, onCount, onWritten }: BoxPartProps) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      {box.state === 'known' && (
        <p>
          <b>{box.name}</b>
          <span className="muted"> · Look whether it is this one.</span>
        </p>
      )}
      {box.state === 'looking' && <p role="status">We look which box it is. You can go on.</p>}
      {box.state === 'later' && (
        <p role="status">No connection. We ask you later which box it is.</p>
      )}
      {box.state === 'new' && (
        <div className="line">
          <p>Nobody has added this box yet.</p>
          <Button onTap={() => setOpen(true)}>Write what it is</Button>
        </div>
      )}
      <div className="box-count">
        <Select
          label="How many?"
          value={String(count)}
          onValue={(value) => onCount(Number(value))}
          options={COUNTS.map((value) => ({ value, label: value }))}
        />
      </div>
      <Sheet title="Which box is it?" isOpen={isOpen} onClose={() => setOpen(false)}>
        <WriteBox
          upc={upc}
          onDone={(product) => {
            setOpen(false);
            onWritten(product);
          }}
        />
      </Sheet>
    </>
  );
}

function WriteBox({ upc, onDone }: { upc: string; onDone: BoxPartProps['onWritten'] }) {
  const [value, setValue] = useState(EMPTY_BOX);
  const [tries, setTries] = useState(0);
  const { sport, boxType } = value;
  function send(): void {
    const product = toBox(value, upc);
    if (product) onDone(product);
    else setTries(tries + 1);
  }
  // The browser says itself that a text is missing. A list has no such word.
  const problems = (name: string) => {
    const isEmpty = (name === 'sport' && !sport) || (name === 'boxType' && !boxType);
    return tries > 0 && isEmpty ? 'Please choose one.' : undefined;
  };
  return (
    <Form onSend={send} error={tries}>
      <BoxFields value={value} onChange={setValue} problems={problems} />
      <Button kind="main" isSubmit>
        That is it
      </Button>
    </Form>
  );
}
