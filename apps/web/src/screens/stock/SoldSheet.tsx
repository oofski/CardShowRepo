'use client';
import { useEffect, useRef, useState } from 'react';

import type { Hold } from '../../offline/copy.ts';
import type { Entry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { money } from '../../text/money.ts';
import { type Sellable, SoldForm } from './SoldForm.tsx';
import { Trouble } from './Trouble.tsx';

interface SoldSheetProps {
  sold: Sellable;
  /** The accepted offer, when this is opened from it. Otherwise the sheet looks for one itself. */
  offer?: Hold;
  isOpen: boolean;
  onClose: () => void;
}

/** Says that a card was sold at the table, also without a connection. */
export function SoldSheet({ isOpen, onClose, ...props }: SoldSheetProps) {
  return (
    <Sheet title="Sold" isOpen={isOpen} onClose={onClose}>
      <Sold {...props} onClose={onClose} />
    </Sheet>
  );
}

/** The question before a sale, and what the API has to say about it. */
function Sold({ sold, offer, onClose }: Omit<SoldSheetProps, 'isOpen'>) {
  const waiting = useWaiting();
  /** `isOther`: it was another card. */
  const [answer, setAnswer] = useState<{ entry: Entry; isOther: boolean }>();
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);

  function goOn(entry?: Entry): void {
    if (entry !== undefined) setAnswer({ entry, isOther: answer !== undefined });
    else if (!isGone.current) onClose(); // or it could be the sheet of the next card by now
  }
  if (answer === undefined) {
    return <SoldForm sold={sold} {...(offer && { offer })} onClose={onClose} onDone={goOn} />;
  }
  const latest = waiting.find(({ id }) => id === answer.entry.id) ?? answer.entry;
  return (
    <>
      <ul className="rows">
        {answer.isOther ? (
          <CardRow item={latest.title} />
        ) : (
          <CardRow item={sold.name} photo={sold.photo} cut={sold.cut} hasBadges />
        )}
      </ul>
      {latest.kind === 'sale' && latest.state === 'done' && (
        <Note kind="good" text={`Sold for ${money(latest.body.priceCents)}.`} />
      )}
      <Trouble entry={latest} onDone={goOn} />
    </>
  );
}
