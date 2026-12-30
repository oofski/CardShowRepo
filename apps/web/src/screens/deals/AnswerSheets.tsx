'use client';
import type { Offer } from '../../api/schema.ts';
import { later } from '../../later.ts';
import type { CardLook } from './CardLine.tsx';

const useSheets = later(() => import('./answer-parts.ts'));
/** Only for an offer online. It has the form for a payment card. */
const useBuySheet = later(() => import('./AcceptSheet.tsx'));

/** What was tapped in a list. yes: accept it. buy: the same online, where it charges a card. hold: show it to the seller. */
export interface Opened {
  what: 'yes' | 'counter' | 'buy' | 'hold';
  offer: Offer;
  card: CardLook;
}

interface AnswerSheetsProps {
  open: Opened | undefined;
  /** All that waits for this person, as it is by now. */
  offers: readonly Offer[];
  onOpen: (next: Opened | undefined) => void;
  /** The time of one is over. */
  onEnd: () => void;
}

/** The sheets that answer an offer from a list, on Home and at a show. */
export function AnswerSheets({ open, offers, onOpen, onEnd }: AnswerSheetsProps) {
  const sheets = useSheets(open !== undefined);
  const buy = useBuySheet(open?.what === 'buy');
  const close = () => onOpen(undefined);
  const at = (what: Opened['what']) => (open?.what === what ? open.offer : undefined);
  /** One that is not in the list any more has ended, or the other side has answered it. */
  const latest = offers.find(({ id }) => id === open?.offer.id);
  const isOver = latest === undefined || !latest.isYourTurn;
  const current = open && (latest ?? { ...open.offer, isYourTurn: false });
  return (
    <>
      {open && sheets && (
        <>
          <sheets.YesSheet
            offer={at('yes')}
            isOver={isOver}
            card={open.card}
            onCounter={() => onOpen({ ...open, what: 'counter' })}
            onClose={close}
          />
          <sheets.HoldSheet
            offer={open.what === 'hold' ? current : undefined}
            isOver={latest?.hold?.isActive !== true}
            card={open.card}
            onEnd={onEnd}
            onClose={close}
          />
          {current && (
            <sheets.CounterSheet
              offer={current}
              priceCents={current.askingPriceCents}
              isOpen={open.what === 'counter'}
              onClose={close}
            />
          )}
        </>
      )}
      {buy && current && (
        <buy.AcceptSheet offer={current} isOpen={open?.what === 'buy'} onClose={close} />
      )}
    </>
  );
}
