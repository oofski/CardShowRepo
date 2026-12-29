'use client';
import { useEffect, useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { putItem, useCopy } from '../../offline/copy.ts';
import type { AddEntry, SaleEntry } from '../../offline/entries.ts';
import { useReading, useWaiting } from '../../offline/waiting.ts';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded, Loading } from '../../parts/Loaded.tsx';
import { replace } from '../../router.tsx';
import { run } from '../../run.ts';
import { formOf, writeUnsaved } from '../../unsaved.ts';
import { ItemForm, shortOf } from './ItemForm.tsx';
import { UnsentCard } from './UnsentCard.tsx';
import { useOwnList } from './own-list.ts';

/**
 * One own card, of a shop or of a collection, also one that waits on this phone. That one has the id of what waits until
 * the API has given it another.
 */
export default function OwnItem({ id }: { id: string }) {
  const list = useOwnList();
  const waiting = useWaiting();
  const reading = useReading();
  const added = waiting.find((one): one is AddEntry => one.kind === 'add' && one.id === id);
  const itemId = added === undefined ? id : added.itemId;
  const isNew = itemId !== undefined && itemId !== id;
  useEffect(() => {
    if (isNew) replace(`${list}/${itemId}`);
  }, [isNew, list, itemId]);

  const sale = waiting.find(
    (one): one is SaleEntry =>
      one.kind === 'sale' &&
      one.state !== 'done' &&
      ('itemId' in one.item ? one.item.itemId === itemId : one.item.addId === id),
  );
  if (reading === 'not yet' || isNew) {
    return (
      <Frame title="My card" back={list}>
        <Loading shapes="page" />
      </Frame>
    );
  }
  if (itemId === undefined && added !== undefined) return <UnsentCard entry={added} sale={sale} />;
  return <Known key={id} itemId={id} sale={sale} />;
}

/** The worker needs a few seconds for a picture. After two minutes something is wrong, and looking does not help. */
const LOOK_EVERY_MS = 3_000;
const LOOK_FOR_MS = 120_000;

function Known({ itemId, sale }: { itemId: string; sale: SaleEntry | undefined }) {
  const { items } = useCopy();
  const list = useOwnList();
  const [isMaking, setMaking] = useState(false);
  const [isLate, setLate] = useState(false);
  const asked = useAnswer(
    'GET /v1/items/{itemId}',
    { path: { itemId } },
    { every: isMaking && !isLate ? LOOK_EVERY_MS : undefined },
  );
  const { data, error, isLoading } = asked;
  const isMakingNow = data?.photos.some(({ status }) => status === 'processing') ?? false;
  if (isMakingNow !== isMaking) setMaking(isMakingNow);
  useEffect(() => {
    if (!isMaking) return;
    const timer = setTimeout(() => setLate(true), LOOK_FOR_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [isMaking]);

  // The inventory can be older than what the API says here, for example after a photo was confirmed.
  useEffect(() => {
    if (data !== undefined && error === null && !isLoading) run(() => putItem(data));
  }, [data, error, isLoading]);

  const kept = items.find((one) => one.id === itemId);
  // Without a connection it is as this phone knows it. A card that is gone for the API is gone.
  const isGone = error !== null && error.status > 0 && error.status < 500;
  const item = data ? shortOf(data) : isGone ? undefined : kept;
  useEffect(() => {
    // Any other no ends, and then they want what they have typed.
    if (error?.code === 'not_found') writeUnsaved(formOf(itemId), undefined);
  }, [error, itemId]);
  if (item === undefined) {
    return (
      <Frame title="My card" back={list}>
        <Loaded by={asked} shapes="page">
          {() => null}
        </Loaded>
      </Frame>
    );
  }
  return <ItemForm item={item} full={data} asked={asked} sale={sale} />;
}
