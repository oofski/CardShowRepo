'use client';
import './deals.css';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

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
import { AddEvidence } from './Evidence.tsx';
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
  const refresh = [ROUTE, 'GET /v1/sales', 'GET /v1/deals'] as const;
  const cancel = useSend('POST /v1/sales/{saleId}/cancel', { refresh });
  const receive = useSend('POST /v1/sales/{saleId}/received', { refresh });
  const withdraw = useSend('POST /v1/disputes/{disputeId}/withdraw', { refresh });
  const sends = [cancel, receive, withdraw];
  const path = { saleId: id };

  /** Whether a sale came from a bid only stands in its offer. undefined: nobody can say it at the moment. */
  async function isFromBid(): Promise<boolean | undefined> {
    const { offerId } = sale;
    if (isBuyer || offerId === null) return false;
    const input = { path: { offerId } };
    const offer = await queries
      .fetchQuery<Offer>({
        queryKey: ['GET /v1/offers/{offerId}', input],
        queryFn: () => call('GET /v1/offers/{offerId}', input),
      })
      .catch(() => undefined);
    return offer && offer.bidId !== null;
  }
  async function askToCancel() {
    // One whose payment has failed never counts.
    const isBid = sale.paymentState === 'failed' ? false : await isFromBid();
    const counts = `${isBid === undefined ? 'When it came from a bid, it' : 'It'} counts against you. When that happens too often, you cannot take bids for a while.`;
    const back = isBuyer
      ? 'Nothing is charged. What was paid already comes back to you.'
      : state === 'sold'
        ? 'The buyer gets all the money back. The card is in your inventory again, and only you see it.'
        : 'The buyer does not get the card.';
    const isSure = await ask({
      title: isBuyer ? 'Cancel the purchase?' : 'Cancel the sale?',
      text: isBid === false ? back : `${back} ${counts}`,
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

  return (
    <Frame
      title={isBuyer ? 'Purchase' : 'Sale'}
      back={isBuyer ? '/deals?tab=purchases' : '/deals?tab=sales'}
      bar={main && button(main, 'main')}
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
            {isOnline && (
              <Steps
                steps={['Accepted', 'Paid', 'Shipped', 'Complete']}
                done={STEPS_DONE[state] ?? 1}
              />
            )}
            <Said
              state={saleState(sale, now())}
              // These waits have no end that means something.
              until={
                dispute?.status === 'admin' || sale.paymentState === 'processing' ? null : dueAt
              }
              onEnd={asked.reload}
            />
            {sends.map(
              (one) =>
                !JUST_OVER.has(one.error?.code ?? '') && <Refused key={one.route} by={one} />,
            )}
            {!isBuyer && sale.isBankDisputeOpen && (
              <Note kind="warn" text="The bank of the buyer is asking for the money back." />
            )}
            {rest.length > 0 && (
              <div className="answers">{rest.map((one) => button(one, 'second'))}</div>
            )}
            <SaleProblem sale={sale} onBroken={asked.reload}>
              {dispute !== null && actions.includes('add_photo') && <AddEvidence saleId={id} />}
            </SaleProblem>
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
          disputeId={dispute.id}
          answer={
            sheet === 'refund' || sheet === 'return' || sheet === 'contest' ? sheet : undefined
          }
          chargedCents={sale.chargedCents}
          hasCard={dispute.reason !== 'not_received'}
          onClose={close}
        />
      )}
    </Frame>
  );
}

const STEPS_DONE: Partial<Record<SaleDetail['state'], number>> = {
  sold: 2,
  shipped: 3,
  delivered: 3,
  disputed: 3,
  completed: 4,
};
