'use client';
import { useState } from 'react';

import type { Send } from '../../api/use-send.ts';
import { useCopy } from '../../offline/copy.ts';
import type { AddEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Note } from '../../parts/Note.tsx';
import { AskForNews } from '../people/PhoneNews.tsx';
import { nameOf } from '../stock/stock.ts';
import { useStockParts } from './later-parts.ts';
import { ShowRefused } from './ShowRefused.tsx';
import { TakePhotos } from './TakePhotos.tsx';

interface SavedCardProps {
  entryId: string;
  /** We are asking the API to show it to others. */
  isAsked: boolean;
  show: Send<'PATCH /v1/items/{itemId}'>;
  isOwner: boolean;
  onAlone: () => unknown;
}

/** What became of a card that was just typed in, and what somebody wants to do next with it. */
export function SavedCard({ entryId, isAsked, show, isOwner, onAlone }: SavedCardProps) {
  const waiting = useWaiting();
  const parts = useStockParts();
  const { items } = useCopy();
  const [isTaking, setTaking] = useState(false);
  const entry = waiting.find((one): one is AddEntry => one.kind === 'add' && one.id === entryId);
  if (entry === undefined) return null; // they have just deleted it
  const { itemId, title, body, sellerId, state } = entry;
  const item = items.find(({ id }) => id === itemId);
  const { slab } = body;
  const isSeen = item !== undefined && item.visibility !== 'private';
  const needsHelp = state === 'stuck';
  const photos = waiting.filter(
    (one) =>
      one.kind === 'photo' &&
      ('addId' in one.item ? one.item.addId === entryId : one.item.itemId === itemId),
  ).length;
  return (
    <div className="stack narrow">
      {!needsHelp && (
        <Note
          kind="good"
          text={
            isAsked
              ? 'Saved. One moment, we show it to others.'
              : isSeen
                ? 'Saved. Everyone sees it now.'
                : itemId === undefined
                  ? 'Saved on this phone. It is sent when there is a connection. Only you see it.'
                  : 'Saved. Only you see it.'
          }
        />
      )}
      {parts && <parts.Trouble entry={entry} />}
      <ShowRefused by={show} isOwner={isOwner} onAlone={onAlone} />
      <ul className="rows">
        <CardRow
          item={(body.cardId === undefined ? nameOf(body) : undefined) ?? item ?? title}
          hasBadges
        />
      </ul>
      <div className="two">
        <Button kind="second" icon="camera" onTap={() => setTaking(true)}>
          {photos > 0 ? `Photos (${photos})` : 'Take photos'}
        </Button>
        <Button href={`/inventory/${itemId ?? entryId}`}>Open it</Button>
      </div>
      <AskForNews after="item" />
      {isTaking && (
        <TakePhotos
          of={{
            item: itemId === undefined ? { addId: entryId } : { itemId },
            sellerId,
            title,
            kind: body.sealedProduct ? 'box' : slab ? 'slab' : 'card',
            ...(slab && { slab: { grader: slab.grader, certNumber: slab.certNumber ?? null } }),
          }}
          sides={['front', 'back']}
          onClose={() => setTaking(false)}
        />
      )}
    </div>
  );
}
