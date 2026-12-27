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
import { Change, Delete } from '../stock/Question.tsx';
import { SoldSheet } from '../stock/SoldSheet.tsx';
import { Trouble } from '../stock/Trouble.tsx';
import './capture.css';
import { TakePhotos } from './TakePhotos.tsx';

/** A card that only this phone knows. As soon as it is sent, its real page takes the place of this one. */
export function UnsentCard({ entry, sale }: { entry: AddEntry; sale: SaleEntry | undefined }) {
  const { id, title, sellerId, body, state, isUnclear } = entry;
  const waiting = useWaiting();
  const [isTaking, setTaking] = useState(false);
  const [isSelling, setSelling] = useState(false);
  const photos = waiting.filter(
    (one) => one.kind === 'photo' && 'addId' in one.item && one.item.addId === id,
  ).length;
  const name = (body.cardId === undefined ? nameOf(body) : undefined) ?? title;
  const { slab } = body;
  const isBox = entry.upc !== undefined || body.sealedProduct || body.sealedProductId;
  const isSent = state === 'done';
  return (
    <Frame
      title="My card"
      back="/inventory"
      bar={
        !sale &&
        !isSent && (
          <>
            <Button kind="main" onTap={() => setSelling(true)}>
              Sold
            </Button>
            <Button kind="second" icon="camera" onTap={() => setTaking(true)}>
              Photos{photos > 0 && ` (${photos})`}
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
              : 'It is saved on this phone, and only you see it. As soon as it is sent, you can show it to others here.'
          }
          action={{ label: 'See what waits', href: '/waiting' }}
        />
        <ul className="rows">
          <CardRow item={name} hasBadges>
            <Price price={askingPrice(body.priceCents ?? null)} />
          </CardRow>
        </ul>
        {state === 'waiting' && !isUnclear && (
          <div className="two">
            <Change entry={entry} label="Change it" />
            <Delete entry={entry} onDone={() => replace('/inventory')} />
          </div>
        )}
        <Trouble entry={entry} />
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
          sides={['front', 'back']}
          onClose={() => setTaking(false)}
        />
      )}
      {isSelling && (
        <SoldSheet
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
