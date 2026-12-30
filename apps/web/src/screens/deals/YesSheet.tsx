'use client';
import './answer-sheets.css';

import { useState } from 'react';

import type { Offer } from '../../api/schema.ts';
import { useIsHere } from '../../here.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useSettings } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { tableText } from '../../text/place.ts';
import { spanText } from '../../text/states.ts';
import { useAnswers } from './answers.ts';

/** What the two sheets show of a card. */
export interface CardLook {
  name: string;
  /** 2023 Donruss Optic Preview #311 Pink, PSA 10. Missing while only the text of the API is known. */
  about?: string;
  photo: string | null;
  number: string | undefined;
}

interface YesSheetProps {
  /** The one that was tapped, or missing while nothing is open. */
  offer: Offer | undefined;
  /** It has changed meanwhile, and nobody may say yes to something else than they have read. */
  isOver: boolean;
  card: CardLook;
  onCounter: () => void;
  onClose: () => void;
}

/** Asks once before a yes in a list, because it puts the card on hold at once. Only where nobody pays with it. */
export function YesSheet({ offer, ...form }: YesSheetProps) {
  const title = offer === undefined ? '' : `Accept ${money(offer.amountCents)}?`;
  return (
    <Sheet title={title} isOpen={offer !== undefined} onClose={form.onClose}>
      {offer && <YesForm key={offer.id} offer={offer} {...form} />}
    </Sheet>
  );
}

function YesForm({ offer, isOver, card, onCounter, onClose }: YesSheetProps & { offer: Offer }) {
  const times = useSettings()?.times;
  const { accept, decline } = useAnswers();
  const isHere = useIsHere();
  const [isDone, setDone] = useState(false);
  const isSending = accept.isSending || decline.isSending;
  const path = { offerId: offer.id };

  async function say(answer: 'yes' | 'no') {
    const sent = await (answer === 'yes' ? accept : decline).send({ path });
    if (sent.answer === undefined) return;
    setDone(true); // the list is loaded again by then, and the offer has changed in it
    toast(answer === 'yes' ? `You agreed on ${money(offer.amountCents)}.` : 'You said no.');
    if (isHere.current) onClose();
  }
  return (
    <>
      <div className="answer-card">
        <Picture className="answer-photo" src={card.photo} number={card.number} />
        <p>
          <b>{card.name}</b>
          {card.about !== undefined && <span className="muted">{card.about}</span>}
        </p>
      </div>
      <p className="answer-says">{whatFollows(offer, times)}</p>
      {isOver && !isSending && !isDone && (
        <Note kind="warn" text="This offer has changed. Close this and look at it again." />
      )}
      <Refused by={accept} />
      <Refused by={decline} />
      <Button
        kind="main"
        isBusy={accept.isSending}
        isDisabled={isOver || decline.isSending}
        onTap={() => say('yes')}
        needsConnection
      >
        Accept {money(offer.amountCents)}
      </Button>
      {/* Far apart, and the no in grey: somebody holds the phone in one hand, in a full hall. */}
      <div className="answer-others">
        <Button isDisabled={isOver || isSending} onTap={onCounter}>
          Counter
        </Button>
        <Button
          isBusy={decline.isSending}
          isDisabled={isOver || accept.isSending}
          onTap={() => say('no')}
          needsConnection
        >
          Decline
        </Button>
      </div>
    </>
  );
}

type Times = NonNullable<ReturnType<typeof useSettings>>['times'] | undefined;

/** What a yes does, before anybody says it. */
function whatFollows({ you, other, inCollection, booth }: Offer, times: Times): string {
  const { displayName } = other;
  if (inCollection) {
    const held =
      you === 'buyer' ? `${displayName} holds it for you` : `It is on hold for ${displayName}`;
    return `${held} for ${spanText(times?.collectionHoldMinutes)}. The two of you then arrange yourselves how to pay and hand it over: ${NO_MONEY_HERE}`;
  }
  const place = booth?.tableNumber ? tableText(booth.tableNumber) : 'their booth';
  return `${displayName} holds it for you for ${spanText(times?.boothHoldMinutes)}. You pay at ${place}.`;
}
