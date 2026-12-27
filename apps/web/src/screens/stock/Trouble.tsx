'use client';
import type { PhotoEntry } from '../../offline/entries.ts';
import { Button } from '../../parts/Button.tsx';
import { useMe } from '../../person.tsx';
import { AddTrouble, Box } from './AddTrouble.tsx';
import { Other, Question, type TroubleProps } from './Question.tsx';
import { Held, SaleTrouble } from './SaleTrouble.tsx';

/** What only the person can answer about something that this phone wanted to send, and the ways to go on. */
export function Trouble({ entry, onDone }: TroubleProps) {
  const code = entry.problem?.code;
  const isMember = useMe()?.sellers.some(({ sellerId }) => sellerId === entry.sellerId) ?? true;
  // The API says the second one to whoever works for another shop.
  const isGone = code === 'forbidden' || (code === 'not_found' && !isMember);
  if (entry.kind === 'sale' && entry.heldFor) return <Held entry={entry} onDone={onDone} />;
  if (entry.kind === 'add' && entry.state === 'draft') {
    return <Box entry={entry} onDone={onDone} />;
  }
  if (entry.state !== 'stuck') return null;
  if (isGone) {
    const text = 'You do not work for this seller any more. Give this to the owner.';
    return <Question entry={entry} onDone={onDone} text={text} />;
  }
  if (entry.kind === 'sale') return <SaleTrouble entry={entry} onDone={onDone} />;
  if (entry.kind === 'add') return <AddTrouble entry={entry} onDone={onDone} />;
  return <PhotoTrouble entry={entry} onDone={onDone} />;
}

function PhotoTrouble({ entry, onDone }: TroubleProps<PhotoEntry>) {
  const { status = 0, code = '' } = entry.problem ?? {};
  const isLost = code === 'photo_missing' || code === 'not_uploaded' || code === 'invalid_request';
  if (!isLost && status > 0) return <Other entry={entry} onDone={onDone} />;
  return (
    <Question
      entry={entry}
      onDone={onDone}
      isKnown={code !== 'not_uploaded'}
      text="This photo did not work. Take it again."
    >
      {'itemId' in entry.item && (
        <Button kind="second" href={`/inventory/${entry.item.itemId}`}>
          Open the card
        </Button>
      )}
    </Question>
  );
}
