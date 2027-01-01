'use client';
import './answer-sheets.css';

import type { CSSProperties } from 'react';

import { now } from '../../api/clock.ts';
import type { Offer } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { TimeLeft, useSecondsLeft } from '../../parts/TimeLeft.tsx';
import { useMe } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { tableParts, tableText } from '../../text/place.ts';
import { offerState } from '../../text/states.ts';
import { usePresentShow } from '../home/present-show.ts';
import { showNameOf } from '../home/show-now.ts';
import { CardLine, type CardLook } from './CardLine.tsx';

interface HoldSheetProps {
  /** As it is by now, or missing while nothing is open. */
  offer: Offer | undefined;
  /** The card is not on hold for them any more: it was let go or sold, or its time is over. */
  isOver: boolean;
  card: CardLook;
  onEnd: () => void;
  onClose: () => void;
}

/** The clocks of a phone and of the API can be so far apart, see clock.ts. */
const LATE_MS = 30_000;

/**
 * What a buyer holds across the booth: whose it is, the card, where, and what the two have agreed on. A seller takes it for
 * true, so nothing of it stays when the hold is over. Without a connection the clock says that.
 */
export function HoldSheet({ offer, isOver, card, onEnd, onClose }: HoldSheetProps) {
  const name = useMe()?.displayName;
  const end = offer?.hold?.expiresAt;
  const isTimeUp = useSecondsLeft(end ? Date.parse(end) + LATE_MS : undefined, now) === 0;
  const isHeld = !isOver && !(end && isTimeUp);
  return (
    <Sheet
      title={
        isHeld ? (
          <>
            <small className="hold-for">On hold for</small> {name}
          </>
        ) : (
          'The hold is over'
        )
      }
      isOpen={offer !== undefined}
      onClose={onClose}
    >
      {offer && isHeld && <Held offer={offer} card={card} onEnd={onEnd} />}
      {offer && !isHeld && <Ended id={offer.id} card={card} />}
    </Sheet>
  );
}

/** Why it is over is not in the list of what waits. Until that is here, the way to it is. */
function Ended({ id, card }: { id: string; card: CardLook }) {
  const { data } = useAnswer('GET /v1/offers/{offerId}', { path: { offerId: id } }, { goodFor: 0 });
  return (
    <>
      <CardLine card={card} />
      <p className="answer-says" role="status">
        {data && !data.hold?.isActive && offerState(data, now()).text}
      </p>
      <Button kind="second" href={`/deals/offers/${id}`}>
        See the offer
      </Button>
    </>
  );
}

function Held({ offer, card, onEnd }: Pick<HoldSheetProps, 'card' | 'onEnd'> & { offer: Offer }) {
  const { id, other, booth, amountCents, hold, threadId, canWrite } = offer;
  const here = usePresentShow();
  const showName = booth && showNameOf(booth, here);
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
        <Picture
          src={card.photo}
          cut={card.cut}
          number={card.number}
          isNumberSaid={card.about !== undefined}
        />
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
        at {[other.displayName, showName].filter(Boolean).join(', ')}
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
