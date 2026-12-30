'use client';
import './answer-sheets.css';

import { useState } from 'react';

import type { Offer } from '../../api/schema.ts';
import { useIsHere } from '../../here.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useSettings } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { tableText } from '../../text/place.ts';
import { spanText } from '../../text/states.ts';
import { usePresentShow } from '../home/present-show.ts';
import { showNameOf } from '../home/show-now.ts';
import { JUST_OVER, useAnswers, usePutAnswer } from './answers.ts';
import { CardLine, type CardLook } from './CardLine.tsx';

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
  const putAnswer = usePutAnswer();
  const here = usePresentShow();
  const [isDone, setDone] = useState(false);
  const isSending = accept.isSending || decline.isSending;
  const path = { offerId: offer.id };
  // It has ended, and the page has not heard of it when somebody taps. The refusal would say more than there is room for.
  const isRefused = [accept, decline].some(({ error }) => JUST_OVER.has(error?.code ?? ''));
  const isGone = isOver || isRefused;

  async function say(answer: 'yes' | 'no') {
    const sent = await (answer === 'yes' ? accept : decline).send({ path });
    if (sent.answer === undefined) return;
    putAnswer(offer.id, sent.answer);
    setDone(true); // the offer is another one from now on, and that is no news for whoever has answered it
    toast(answer === 'yes' ? `You agreed on ${money(offer.amountCents)}.` : 'You said no.');
    if (isHere.current) onClose();
  }
  return (
    <>
      <CardLine card={card} />
      <p className="answer-says">{whatFollows(offer, times, here)}</p>
      {isGone && !isSending && !isDone && (
        <Note
          kind="warn"
          text="This offer has changed."
          action={{ label: 'See what happened', href: `/deals/offers/${offer.id}` }}
        />
      )}
      {!isRefused && (
        <>
          <Refused by={accept} />
          <Refused by={decline} />
        </>
      )}
      <Button
        kind="main"
        isBusy={accept.isSending}
        isDisabled={isGone || decline.isSending}
        onTap={() => say('yes')}
        needsConnection
      >
        Accept {money(offer.amountCents)}
      </Button>
      {/* Far apart, and the no in grey: somebody holds the phone in one hand, in a full hall. */}
      <div className="answer-others">
        <Button isDisabled={isGone || isSending} onTap={onCounter}>
          Counter
        </Button>
        <Button
          isBusy={decline.isSending}
          isDisabled={isGone || accept.isSending}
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
function whatFollows(
  { you, other, inCollection, booth }: Offer,
  times: Times,
  here: ReturnType<typeof usePresentShow>,
): string {
  const { displayName } = other;
  if (inCollection) {
    const held =
      you === 'buyer' ? `${displayName} holds it for you` : `It is on hold for ${displayName}`;
    return `${held} for ${spanText(times?.collectionHoldMinutes)}. The two of you then arrange yourselves how to pay and hand it over: ${NO_MONEY_HERE}`;
  }
  const number = booth?.tableNumber ? tableText(booth.tableNumber) : 'their booth';
  const place = [number, booth && showNameOf(booth, here)].filter(Boolean).join(', ');
  return `${displayName} holds it for you for ${spanText(times?.boothHoldMinutes)}. You pay at ${place}.`;
}
