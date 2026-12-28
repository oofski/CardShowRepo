'use client';
import './deals.css';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import { now } from '../../api/clock.ts';
import type { Offer, SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Steps } from '../../parts/Steps.tsx';
import { toast } from '../../parts/toast.tsx';
import { useSettings } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { actionLabel, saleState, spanText } from '../../text/states.ts';
import { AnswerSheet, type DisputeAnswer } from './AnswerSheet.tsx';
import { PaySheet } from './PaySheet.tsx';
import { ProblemSheet } from './ProblemSheet.tsx';
import { RatingSheet } from './RatingSheet.tsx';
import { SaleFacts } from './SaleFacts.tsx';
import { SaleParcels } from './SaleParcels.tsx';
import { SaleProblem } from './SaleProblem.tsx';
import { SaleRatings } from './SaleRatings.tsx';
import { Said } from './Said.tsx';
import { ShipSheet } from './ShipSheet.tsx';
import { useSeen, useWatched, WATCH_MS } from './watched.ts';

const ROUTE = 'GET /v1/sales/{saleId}';
/** A worker looks at a photo within seconds. */
const PHOTO_MS = 3_000;

const MOVING = new Set(['processing', 'cancelling', 'refund_pending']);

type Action = SaleDetail['actions'][number];
/** The one thing to do now stands in the bar of the page, and everything else below what it is about. */
const MAIN: readonly Action[] = ['pay', 'ship', 'confirm_received', 'rate'];
/** These stand next to what they are about, and the end of all of it at the end of the page. */
const ELSEWHERE: readonly Action[] = ['add_photo', 'correct_tracking', 'cancel'];

export default function SalePage({ id }: { id: string }) {
  const asked = useWatched(ROUTE, { path: { saleId: id } }, ({ state, paymentState, photos }) => {
    if (photos.some(({ status }) => status === 'processing')) return PHOTO_MS;
    // The money can still be on its way when the sale itself is over.
    const isOver = ['completed', 'refunded', 'cancelled'].includes(state);
    return isOver && !MOVING.has(paymentState) ? undefined : WATCH_MS;
  });
  useSeen(id);
  if (asked.data === undefined) {
    return (
      <Frame title="Sale" back="/deals">
        <Loaded by={asked} shapes="page">
          {() => null}
        </Loaded>
      </Frame>
    );
  }
  return <OneSale sale={asked.data} asked={asked} />;
}

/** After these the page shows how it is now, and nothing has to be said on top of that. */
const JUST_OVER = new Set(['sale_over', 'dispute_closed', 'not_your_turn', 'not_shipped']);

type OpenSheet = 'pay' | 'ship' | 'correct' | 'problem' | 'rate' | DisputeAnswer;

function OneSale({
  sale,
  asked,
}: {
  sale: SaleDetail;
  asked: ReturnType<typeof useWatched<typeof ROUTE>>;
}) {
  const { id, you, other, item, channel, state, actions, dispute, threadId, dueAt } = sale;
  const isBuyer = you === 'buyer';
  const isOnline = channel === 'online';
  const inspection = spanText(useSettings()?.times.inspectionMinutes);
  const { call } = useServices();
  const queries = useQueryClient();
  const [sheet, setSheet] = useState<OpenSheet>();
  const close = () => setSheet(undefined);
  const refresh = [...ABOUT_SALES, 'GET /v1/items'] as const; // a card can come back to the inventory
  const cancel = useSend('POST /v1/sales/{saleId}/cancel', { refresh });
  const receive = useSend('POST /v1/sales/{saleId}/received', { refresh });
  const withdraw = useSend('POST /v1/disputes/{disputeId}/withdraw', { refresh });
  const path = { saleId: id };
  /** Next to the button that it is about. */
  const refusal = (one: typeof cancel | typeof receive | typeof withdraw) =>
    !JUST_OVER.has(one.error?.code ?? '') && <Refused by={one} />;

  /** Whether a sale came from a bid only stands in its offer. undefined: nobody can say it at the moment. */
  async function isFromBid(): Promise<boolean | undefined> {
    const { offerId } = sale;
    if (offerId === null) return false;
    const input = { path: { offerId } };
    const offer = await queries
      .fetchQuery<Offer>({
        queryKey: ['GET /v1/offers/{offerId}', input],
        queryFn: () => call('GET /v1/offers/{offerId}', input),
      })
      .catch(() => undefined);
    return offer && offer.bidId !== null;
  }
  /** What has to be known before: for a buyer each one counts, and for a seller one from a bid. */
  async function whatCounts(): Promise<string> {
    if (isBuyer) {
      return ' It counts against you. When that happens too often, you cannot bid for a while.';
    }
    // When the payment had failed, the seller did nothing wrong.
    const isBid = sale.paymentState === 'failed' ? false : await isFromBid();
    if (isBid === false) return '';
    return ` ${isBid ? 'It' : 'When it came from a bid, it'} counts against you. When that happens too often, you cannot take bids for a while.`;
  }
  async function askToCancel() {
    const counts = await whatCounts();
    const back = isBuyer
      ? 'Nothing is charged. What was paid already comes back to you.'
      : state === 'sold'
        ? 'The buyer gets all the money back. The card is in your inventory again, and only your shop sees it.'
        : 'The buyer does not get the card.';
    const isSure = await ask({
      title: isBuyer ? 'Cancel the purchase?' : 'Cancel the sale?',
      text: back + counts,
      yes: 'Cancel it',
      no: isBuyer ? 'Keep it' : 'Keep the sale',
      careful: true,
    });
    if (isSure) await cancel.send({ path });
  }
  async function askIfHere() {
    const isHere = await ask({
      title: 'Do you have the card in your hands?',
      text: isBuyer
        ? `Then you have ${inspection} to report a problem.`
        : 'The buyer then gets all the money back.',
      yes: 'It is here',
      no: 'Not yet',
    });
    if (!isHere) return;
    const { answer } = await receive.send({ path });
    if (answer !== undefined) toast('Thank you.');
  }
  async function askIfWell() {
    if (dispute === null) return;
    const isWell = await ask({
      title: 'All is well?',
      text: 'This is final, and the seller gets the money.',
      yes: 'All is well',
      no: 'Not yet',
      careful: true,
    });
    if (isWell) await withdraw.send({ path: { disputeId: dispute.id } });
  }

  const tap: Record<Action, () => unknown> = {
    pay: () => setSheet('pay'),
    ship: () => setSheet('ship'),
    correct_tracking: () => setSheet('correct'),
    confirm_received: askIfHere,
    report_problem: () => setSheet('problem'),
    report_not_received: () => setSheet('problem'),
    refund: () => setSheet('refund'),
    take_back: () => setSheet('return'),
    contest: () => setSheet('contest'),
    withdraw: askIfWell,
    cancel: askToCancel,
    rate: () => setSheet('rate'),
    add_photo: () => {},
  };
  const isBusy: Partial<Record<Action, boolean>> = {
    cancel: cancel.isSending,
    confirm_received: receive.isSending,
    withdraw: withdraw.isSending,
  };
  const button = (action: Action, kind: 'main' | 'second') => {
    const label = actionLabel(action, sale, you);
    return (
      label && (
        <Button
          key={action}
          kind={kind}
          isBusy={isBusy[action] ?? false}
          onTap={tap[action]}
          needsConnection
        >
          {label}
        </Button>
      )
    );
  };
  const main = MAIN.find((action) => actions.includes(action));
  // Both open the same sheet, which has all the reasons that are possible now.
  const isTwice = (action: Action) =>
    action === 'report_not_received' && actions.includes('report_problem');
  const rest = actions.filter(
    (action) => action !== main && !ELSEWHERE.includes(action) && !isTwice(action),
  );
  const parcel = isBuyer ? sale.returnShipment : sale.shipment;
  const done = STEPS_DONE[state];
  /** The card must not go now, so there is no time for it either. */
  const isStopped = state === 'sold' && sale.isBankDisputeOpen && !actions.includes('ship');
  // These waits have no end that means something.
  const isEndless = isStopped || dispute?.status === 'admin' || sale.paymentState === 'processing';

  return (
    <Frame
      title={isBuyer ? 'Purchase' : 'Sale'}
      back={isBuyer ? '/deals?tab=purchases' : '/deals?tab=sales'}
      bar={
        main && (
          <div className="answers">
            {refusal(receive)}
            {button(main, 'main')}
          </div>
        )
      }
      icons={
        threadId !== null &&
        other !== null && (
          <IconButton
            icon="message"
            label={`Write to ${other.displayName}`}
            href={`/deals/messages/${threadId}`}
          />
        )
      }
    >
      <Loaded by={asked}>
        {() => (
          <div className="stack narrow">
            {isOnline && done !== undefined && (
              <Steps steps={['Accepted', 'Paid', 'Shipped', 'Complete']} done={done} />
            )}
            <Said
              state={saleState(sale, now())}
              until={isEndless ? null : dueAt}
              onEnd={asked.reload}
            />
            {isBuyer && sale.paymentState === 'failed' && (
              <p className="muted">
                A purchase that is not paid counts against you. When that happens too often, you
                cannot bid for a while.
              </p>
            )}
            {!isBuyer && sale.isBankDisputeOpen && !isStopped && (
              <Note kind="warn" text="The bank of the buyer is asking for the money back." />
            )}
            {refusal(withdraw)}
            {rest.length > 0 && (
              <div className="answers">{rest.map((one) => button(one, 'second'))}</div>
            )}
            <SaleProblem sale={sale} />
            <SaleParcels sale={sale}>
              {actions.includes('correct_tracking') && button('correct_tracking', 'second')}
            </SaleParcels>
            <ul className="rows">
              <CardRow
                item={item.title ?? 'A slab without a name'}
                photo={item.photo}
                {...(!isBuyer && { href: `/inventory/${item.id}` })}
              />
            </ul>
            {other !== null && (
              <section className="panel">
                <PersonLine person={other} {...(isBuyer && { href: `/sellers/${other.handle}` })} />
              </section>
            )}
            <SaleFacts sale={sale} />
            <SaleRatings sale={sale} />
            {refusal(cancel)}
            {actions.includes('cancel') && button('cancel', 'second')}
          </div>
        )}
      </Loaded>
      <PaySheet sale={sale} isOpen={sheet === 'pay'} onClose={close} />
      <ShipSheet
        saleId={id}
        parcel={sheet === 'correct' ? parcel : null}
        isOpen={sheet === 'ship' || sheet === 'correct'}
        onClose={close}
      />
      <ProblemSheet sale={sale} isOpen={sheet === 'problem'} onClose={close} />
      <RatingSheet sale={sale} isOpen={sheet === 'rate'} onClose={close} />
      {dispute !== null && (
        <AnswerSheet
          sale={sale}
          dispute={dispute}
          answer={
            sheet === 'refund' || sheet === 'return' || sheet === 'contest' ? sheet : undefined
          }
          onClose={close}
        />
      )}
    </Frame>
  );
}

/** None for a sale that came to nothing: it has no next step. */
const STEPS_DONE: Partial<Record<SaleDetail['state'], number>> = {
  reserved: 1,
  sold: 2,
  shipped: 3,
  delivered: 3,
  disputed: 3,
  completed: 4,
};
