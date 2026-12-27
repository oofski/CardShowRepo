'use client';
import { useState } from 'react';

import { useAnswer } from '../../src/api/use-answer.ts';
import { takeWish } from '../../src/auth/steps.ts';
import { Button, IconButton } from '../../src/parts/Button.tsx';
import { Frame } from '../../src/parts/Frame.tsx';
import { Loaded } from '../../src/parts/Loaded.tsx';
import { Price } from '../../src/parts/Price.tsx';
import { usePayments, useWho } from '../../src/person.tsx';
import { BidSheet } from '../../src/screens/deals/BidSheet.tsx';
import { OfferSheet } from '../../src/screens/deals/OfferSheet.tsx';
import { WriteSheet } from '../../src/screens/deals/WriteSheet.tsx';
import { cardName } from '../../src/text/card-name.ts';

/** In place of the page of a card: opens the sheets as that one does, and with the same words on its buttons. */
export default function Card({ id }: { id: string }) {
  const isIn = useWho().state === 'account';
  return <Opened key={String(isIn)} id={id} />;
}

function Opened({ id }: { id: string }) {
  const isIn = useWho().state === 'account';
  const payments = usePayments();
  const asked = useAnswer('GET /v1/listings/{itemId}', { path: { itemId: id } });
  const [offer] = useState(() => (isIn ? takeWish('offer', id) : undefined));
  const [message] = useState(() => (isIn ? takeWish('message', id) : undefined));
  const [sheet, setSheet] = useState(offer ? 'offer' : message ? 'message' : undefined);
  const close = () => setSheet(undefined);
  const listing = asked.data;
  const slab = listing?.slab;
  return (
    <Frame
      title="Card"
      back="/cards"
      bar={
        listing && (
          <>
            <Button kind="main" onTap={() => setSheet('offer')}>
              Make offer
            </Button>
            {payments && <Button onTap={() => setSheet('bid')}>Place bid</Button>}
            <IconButton
              icon="message"
              label="Message the seller"
              onTap={() => setSheet('message')}
            />
          </>
        )
      }
    >
      <Loaded by={asked}>
        {(found) => (
          <>
            <h2>{cardName(found).line1}</h2>
            <Price price={found.price} isLarge />
          </>
        )}
      </Loaded>
      {listing && (
        <OfferSheet
          listing={listing}
          {...(offer && { amountCents: offer.amountCents })}
          isOpen={sheet === 'offer'}
          onClose={close}
        />
      )}
      {listing?.card && slab?.grade && (
        <BidSheet
          about={{ cardId: listing.card.id, slab: { grader: slab.grader, grade: slab.grade } }}
          isOpen={sheet === 'bid'}
          onClose={close}
        />
      )}
      <WriteSheet
        itemId={id}
        {...(message && { text: message.text })}
        isOpen={sheet === 'message'}
        onClose={close}
      />
    </Frame>
  );
}
