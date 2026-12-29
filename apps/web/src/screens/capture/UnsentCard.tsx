'use client';
import { useState } from 'react';

import type { AddEntry, SaleEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import { replace } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { nameOf } from '../stock/stock.ts';
import './capture.css';
import { useStockParts } from './later-parts.ts';
import { useOwnList } from './own-list.ts';
import { photosOfNew } from './photo-text.ts';
import { TakePhotos } from './TakePhotos.tsx';

/** A card that only this phone knows. As soon as it is sent, its real page takes the place of this one. */
export function UnsentCard({ entry, sale }: { entry: AddEntry; sale: SaleEntry | undefined }) {
  const { id, title, sellerId, body, state, isUnclear, isForCollection } = entry;
  const list = useOwnList();
  const waiting = useWaiting();
  const parts = useStockParts();
  const [isTaking, setTaking] = useState(false);
  const [isSelling, setSelling] = useState(false);
  const photos = photosOfNew(waiting, entry);
  const name = (body.cardId === undefined ? nameOf(body) : undefined) ?? title;
  const { slab } = body;
  const isBox = entry.upc !== undefined || body.sealedProduct || body.sealedProductId;
  const isSent = state === 'done';
  return (
    <Frame
      title="My card"
      back={list}
      bar={
        !sale &&
        !isSent && (
          <>
            {!isForCollection && (
              <Button kind="main" onTap={() => setSelling(true)}>
                Sold
              </Button>
            )}
            <Button kind="second" icon="camera" onTap={() => setTaking(true)}>
              Photos{photos.count > 0 && ` (${photos.count})`}
            </Button>
          </>
        )
      }
    >
      <div className="stack narrow">
        <Note
          kind="info"
          text={
            sale
              ? `You have sold it for ${money(sale.body.priceCents)}. That is not sent yet.`
              : isForCollection
                ? 'It is saved on this phone, and nobody else sees it yet. It goes into your collection when there is a connection.'
                : 'It is saved on this phone, and nobody else sees it yet. As soon as it is sent, you can show it to others here.'
          }
          action={{ label: 'See what waits', href: '/waiting' }}
        />
        <ul className="rows">
          <CardRow item={name} hasBadges>
            {!isForCollection && <Price price={askingPrice(body.priceCents ?? null)} />}
          </CardRow>
        </ul>
        {state === 'waiting' && !isUnclear && parts && (
          <div className="two">
            <parts.Change entry={entry} label="Change it" />
            <parts.Delete entry={entry} onDone={() => replace(list)} />
          </div>
        )}
        {parts && <parts.Trouble entry={entry} />}
      </div>
      {isTaking && (
        <TakePhotos
          of={{
            item: { addId: id },
            sellerId,
            title,
            kind: isBox ? 'box' : slab ? 'slab' : 'card',
            ...(slab && { slab: { grader: slab.grader, certNumber: slab.certNumber ?? null } }),
          }}
          sides={photos.next}
          onClose={() => setTaking(false)}
        />
      )}
      {isSelling && parts && (
        <parts.SoldSheet
          sold={{
            item: { addId: id },
            sellerId,
            name,
            photo: null,
            priceCents: body.priceCents ?? null,
          }}
          isOpen
          onClose={() => setSelling(false)}
        />
      )}
    </Frame>
  );
}
