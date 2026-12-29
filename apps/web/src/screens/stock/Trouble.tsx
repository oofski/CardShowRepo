'use client';
import type { PhotoEntry } from '../../offline/entries.ts';
import { Button } from '../../parts/Button.tsx';
import { useMe } from '../../person.tsx';
import { useAddress } from '../../router.tsx';
import { AddTrouble, Box } from './AddTrouble.tsx';
import { Other, Question, type TroubleProps } from './Question.tsx';
import { Held, SaleTrouble } from './SaleTrouble.tsx';

/** What only the person can answer about something that this phone wanted to send, and the ways to go on. */
export function Trouble({ entry, onDone }: TroubleProps) {
  const me = useMe();
  const isShop = me?.sellers.some(({ sellerId }) => sellerId === entry.sellerId) ?? true;
  // It is empty when the collection had not begun yet.
  const isMember = isShop || ['', me?.collection?.sellerId].includes(entry.sellerId);
  if (entry.kind === 'sale' && entry.heldFor) return <Held entry={entry} onDone={onDone} />;
  if (entry.state !== 'stuck' && entry.state !== 'draft') return null;
  if (!isMember) {
    // Whatever the API has refused, nothing that they do can send it now.
    const text = 'You do not work for this seller any more. Give this to the owner.';
    return <Question entry={entry} onDone={onDone} text={text} />;
  }
  if (entry.kind === 'add' && entry.state === 'draft') {
    return <Box entry={entry} onDone={onDone} />;
  }
  if (entry.kind === 'sale') return <SaleTrouble entry={entry} onDone={onDone} />;
  if (entry.kind === 'add') return <AddTrouble entry={entry} onDone={onDone} />;
  return <PhotoTrouble entry={entry} onDone={onDone} />;
}

function PhotoTrouble({ entry, onDone }: TroubleProps<PhotoEntry>) {
  const { path } = useAddress();
  const isShop = useMe()?.sellers.some(({ sellerId }) => sellerId === entry.sellerId) ?? true;
  const { status = 0, code = '' } = entry.problem ?? {};
  const list = isShop ? '/inventory' : '/collection';
  const card = 'itemId' in entry.item ? `${list}/${entry.item.itemId}` : path;
  if (code === 'not_uploaded') {
    // Nothing is wrong with it.
    const text = 'This photo did not get through. It is still on this phone.';
    return <Question entry={entry} onDone={onDone} isKnown={false} text={text} />;
  }
  const isLost = code === 'photo_missing' || code === 'invalid_request';
  if (!isLost && status > 0) return <Other entry={entry} onDone={onDone} />;
  return (
    <Question entry={entry} onDone={onDone} text="This photo did not work. Take it again.">
      {card !== path && (
        <Button kind="second" href={card}>
          Open the card
        </Button>
      )}
    </Question>
  );
}
