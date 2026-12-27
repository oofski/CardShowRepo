'use client';
import './shop.css';

import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { type Shop, useShop } from '../../person.tsx';
import { AskForNews } from '../people/PhoneNews.tsx';
import { AddShow } from './AddShow.tsx';
import { cardsText } from './FoundList.tsx';
import { OneTable } from './OneTable.tsx';
import { TableSign } from './TableSign.tsx';

/** Where a shop is next, and the sign for its table. */
export default function Tables() {
  const shop = useShop();
  return (
    <Frame title="My tables" back="/account">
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
                onDone={() => {
                  setAdding(false);
                  setAdded(true);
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
