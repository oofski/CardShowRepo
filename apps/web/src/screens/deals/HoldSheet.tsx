'use client';
import './answer-sheets.css';

import type { CSSProperties } from 'react';

import type { Offer } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { useMe } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { tableParts, tableText } from '../../text/place.ts';
import type { CardLook } from './YesSheet.tsx';

interface HoldSheetProps {
  offer: Offer | undefined;
  card: CardLook;
  onEnd: () => void;
  onClose: () => void;
}

/** What a buyer holds across the booth: whose it is, the card, where, and what the two have agreed on. */
export function HoldSheet({ offer, card, onEnd, onClose }: HoldSheetProps) {
  const name = useMe()?.displayName;
  return (
    <Sheet
      title={
        <>
          <small className="hold-for">On hold for</small> {name}
        </>
      }
      isOpen={offer !== undefined}
      onClose={onClose}
    >
      {offer && <Held offer={offer} card={card} onEnd={onEnd} />}
    </Sheet>
  );
}

function Held({ offer, card, onEnd }: Pick<HoldSheetProps, 'card' | 'onEnd'> & { offer: Offer }) {
  const { id, other, booth, amountCents, hold, threadId, canWrite } = offer;
  const table = booth?.tableNumber ? tableText(booth.tableNumber) : undefined;
  // "Booth 7" in two sizes. A place with a name, such as Lobby, has only one.
  const { word, number } = booth?.tableNumber
    ? tableParts(booth.tableNumber)
    : { word: '', number: undefined };
  const price = money(amountCents);
  const letters = Math.max(price.length, number?.length ?? 0, 3);
  return (
    <>
      <div className="hold-proof">
        <Picture src={card.photo} number={card.number} />
        <div>
          {/* As large as the longest of the two fits. */}
          <p style={{ '--letters': letters } as CSSProperties}>
            {number !== undefined && (
              <>
                <span className="muted">{word || 'At'}</span>{' '}
                <span className="hold-large where-it-is">{number}</span>{' '}
              </>
            )}
            <span className="hold-large">{price}</span>
          </p>
        </div>
      </div>
      <p>
        <b className="hold-card">{card.name}</b>
        {card.about !== undefined && <span className="muted">{card.about}</span>}
      </p>
      <p>
        {hold?.expiresAt && (
          <b>
            <TimeLeft until={hold.expiresAt} onEnd={onEnd} />
          </b>
        )}{' '}
        at {other.displayName}
        {table === undefined && '. Ask them where they are.'}
      </p>
      {threadId !== null && canWrite ? (
        <Button kind="second" href={`/deals/messages/${threadId}`}>
          Message seller
        </Button>
      ) : (
        <Button kind="second" href={`/deals/offers/${id}`}>
          See the offer
        </Button>
      )}
    </>
  );
}
