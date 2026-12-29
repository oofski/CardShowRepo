'use client';
import './shop.css';

import { useState } from 'react';

import type { SellerBooth } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { type Shop, useShop, useSide } from '../../person.tsx';
import { tableText } from '../../text/place.ts';
import { AskForNews } from '../people/AskForNews.tsx';
import { AddShow, type TypedTable } from './AddShow.tsx';
import { cardsText } from './cards-text.ts';
import { isSameTable, OneTable } from './OneTable.tsx';
import { TableSign } from './TableSign.tsx';

/** Where a shop is next, and the sign for its table. */
export default function Tables() {
  const shop = useShop();
  const isInMenu = useSide() === 'seller';
  return (
    <Frame title="My booths" {...(!isInMenu && { back: '/account' })}>
      <div className="narrow stack">
        <WorkingFor />
        {shop && <Places key={shop.sellerId} shop={shop} />}
      </div>
    </Frame>
  );
}

function Places({ shop }: { shop: Shop }) {
  const { sellerId } = shop;
  const places = useAnswer('GET /v1/seller/booths', { query: { sellerId } });
  const [isAdding, setAdding] = useState(false);
  const [wasAdded, setAdded] = useState(false);
  const [typed, setTyped] = useState<TypedTable>();
  return (
    <>
      <Loaded by={places}>
        {({ booths, itemsWithoutShow }) => (
          <>
            {itemsWithoutShow > 0 && (
              <Note
                kind="info"
                text={`${cardsText(itemsWithoutShow)} ${itemsWithoutShow === 1 ? 'waits' : 'wait'} for your next show. Add it.`}
              />
            )}
            {booths.length === 0 && <Empty text="You are at no show yet." />}
            {typed &&
              booths
                .filter(({ show }) => show.id === typed.showId)
                .map((booth) => <OtherTable key={booth.id} typed={typed.table} booth={booth} />)}
            {booths.map((booth) => (
              <OneTable key={booth.id} booth={booth} />
            ))}
            {wasAdded && <AskForNews after="table" />}
            <Button kind="main" icon="plus" needsConnection onTap={() => setAdding(true)}>
              Add a show
            </Button>
            <Sheet title="Add a show" isOpen={isAdding} onClose={() => setAdding(false)}>
              <AddShow
                sellerId={sellerId}
                known={booths.map(({ show }) => show.id)}
                onDone={(before) => {
                  setAdding(false);
                  setAdded(true);
                  setTyped(before);
                }}
              />
            </Sheet>
          </>
        )}
      </Loaded>
      <TableSign seller={shop.seller} />
    </>
  );
}

/** Buyers are sent to the table that was saved first, so nobody may think that it is the one that they have typed. */
function OtherTable({ typed, booth }: { typed: string; booth: SellerBooth }) {
  const { show, tableNumber } = booth;
  const [theirs] = useState(tableNumber);
  if (tableNumber !== theirs || isSameTable(typed, theirs)) return null;
  const table = theirs === null ? 'Booth not known yet' : tableText(theirs);
  return (
    <Note
      kind="warn"
      text={`Your team has added ${show.name} already. It says: ${table}. Change it if that is wrong.`}
    />
  );
}
