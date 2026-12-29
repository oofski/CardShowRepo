'use client';
import { type ReactNode, useState } from 'react';

import type { AddEntry, Entry, SaleEntry } from '../../offline/entries.ts';
import { changeEntry, holdBack, tryAgain, useWaiting } from '../../offline/waiting.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { ChangeSheet } from './ChangeSheet.tsx';
import { asText, problemText } from './entry-text.ts';
import { tellWhatHappened } from './late.ts';
import { NotKept } from './PhoneFull.tsx';

export interface TroubleProps<E extends Entry = Entry> {
  entry: E;
  /** The person has said how it goes on. `next`: another entry has taken the place of this one, and has a question too. */
  onDone?: ((next?: Entry) => void) | undefined;
}

/** The question, its answers, and what is always possible. */
export function Question({
  entry,
  text,
  isKnown = true,
  onDone,
  children,
}: TroubleProps & { text: ReactNode; isKnown?: boolean; children?: ReactNode }) {
  return (
    <div className="stack tight">
      <p role="status">{text}</p>
      <div className="row-buttons">
        {children}
        {!isKnown && <Button onTap={() => tryAgain(entry.id)}>Try again</Button>}
        <Button icon="copy" onTap={() => copyText(asText(entry))}>
          Copy as text
        </Button>
        <Delete entry={entry} onDone={onDone} />
      </div>
      <NotKept id={entry.id} />
    </div>
  );
}

async function copyText(text: string): Promise<void> {
  const ok = [{ value: 'ok', label: 'All right' }] as const;
  await navigator.clipboard.writeText(text).then(
    () => choose({ title: 'Copied', text, options: ok }),
    // Not every browser lets a page do it. Then a finger can mark the words.
    () => choose({ title: 'Mark this text to copy it', text, options: ok }),
  );
}

const WHAT = { sale: 'this sale', add: 'this card', photo: 'this photo' };

/** Nothing goes away without a question, because nobody else knows of it. */
export function Delete({ entry, onDone }: TroubleProps) {
  const waiting = useWaiting();
  const parts = waiting.filter(
    (one) => one.kind !== 'add' && 'addId' in one.item && one.item.addId === entry.id,
  );
  const [sale, photos] = ['sale', 'photo'].map((kind) => parts.some((one) => one.kind === kind));
  const together = sale
    ? photos
      ? 'Its sale and its photos go'
      : 'Its sale goes'
    : 'Its photos go';
  async function remove() {
    const title = entry.isUnclear
      ? `It may have been saved. Look in your ${entry.kind === 'add' && entry.isForCollection ? 'collection' : 'inventory'} first. Delete it here?`
      : `Delete ${WHAT[entry.kind]} from the phone? It has not been sent.`;
    const release = holdBack(entry.id);
    const isSure = await ask({
      title,
      ...(parts.length > 0 && { text: `${together} with it.` }),
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    let isDeleted = false;
    try {
      isDeleted = isSure && (await changeEntry(entry.id, 'delete'));
    } finally {
      release(); // also when the phone does not do it, or this one would never go out
    }
    if (isDeleted) onDone?.();
    else if (isSure) await tellWhatHappened(entry.id);
  }
  return (
    <Button icon="trash" onTap={remove}>
      Delete
    </Button>
  );
}

/** Everything that has no question of its own. */
export function Other({ entry, onDone }: TroubleProps) {
  const { problem } = entry;
  const isWrong = problem?.code === 'invalid_request';
  const text = isWrong
    ? 'Something is missing or wrong.'
    : problem && problemText(entry, problem).text;
  return (
    <Question entry={entry} onDone={onDone} isKnown={isWrong} text={text}>
      {entry.kind !== 'photo' && !entry.isUnclear && (
        <Change entry={entry} label="Change it" kind={isWrong ? 'main' : 'quiet'} />
      )}
    </Question>
  );
}

/** Opens what was typed. Afterwards it goes out again. */
export function Change({
  entry,
  label,
  kind = 'quiet',
}: {
  entry: AddEntry | SaleEntry;
  label: string;
  kind?: 'main' | 'quiet';
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button kind={kind} onTap={() => setOpen(true)}>
        {label}
      </Button>
      <ChangeSheet entry={entry} isOpen={isOpen} onClose={() => setOpen(false)} />
    </>
  );
}
