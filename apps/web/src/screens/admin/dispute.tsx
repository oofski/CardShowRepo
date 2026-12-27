'use client';
import './admin.css';

import { useState } from 'react';

import type { ReadRoute } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { DisputeCase, DisputePhoto } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { money } from '../../text/money.ts';
import { dayText, timeText } from '../../text/times.ts';
import { AboutPerson } from './AboutPerson.tsx';
import { NOTE_LENGTH } from './Tell.tsx';
import { ANSWERS, PROBLEMS } from './words.ts';

const ROUTE = 'GET /v1/admin/disputes/{disputeId}';
const REFRESH = [
  ROUTE,
  'GET /v1/admin/disputes',
  'GET /v1/admin/overview',
] as const satisfies ReadRoute[];

/** Whom it waits for. */
const WAITS_FOR: Record<DisputeCase['status'], string> = {
  seller: 'It waits for the seller.',
  admin: 'It waits for one of us.',
  return: 'The buyer has to send the card back.',
  returning: 'The card is on its way back.',
  closed: 'It is settled.',
};
const ENDINGS: Record<NonNullable<DisputeCase['decision']>, string> = {
  refunded: 'The buyer got the money back.',
  rejected: 'The seller was paid.',
  withdrawn: 'The buyer took it back.',
  not_returned: 'The card was not sent back, so the seller was paid.',
  money_went_back: 'The bank of the buyer took the money back.',
};

/** Both sides of a sale that went wrong. The API writes down who has looked. */
export default function Dispute({ id }: { id: string }) {
  const found = useAnswer(ROUTE, { path: { disputeId: id } });
  return (
    <Frame title="Problem with a sale" back="/admin/disputes">
      <div className="narrow stack">
        <Loaded by={found} shapes="page">
          {(one) => (
            <>
              <About one={one} />
              <Side one={one} side="buyer" onBroken={found.reload} />
              <Side one={one} side="seller" onBroken={found.reload} />
              <Parcels one={one} />
              <BankCases one={one} />
              {one.status === 'admin' && <Decide one={one} />}
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

function About({ one }: { one: DisputeCase }) {
  const { sale, reason, status, decision, decisionNote } = one;
  const { itemRemovedAt } = sale;
  return (
    <section className="panel stack">
      <h2>{sale.title ?? 'A slab without a name'}</h2>
      <p>
        <b>{PROBLEMS[reason]}.</b> {decision ? ENDINGS[decision] : WAITS_FOR[status]}
      </p>
      {decisionNote !== null && <p className="admin-typed">{decisionNote}</p>}
      {reason === 'check' && (
        <p>
          One of the two is locked out, or we have taken the card down. The buyer has not
          complained, and both only read that we look at it. Do not write more than that.
        </p>
      )}
      <dl className="facts">
        <div>
          <dt>Price</dt>
          <dd>{money(sale.priceCents)}</dd>
        </div>
        <div>
          <dt>The buyer paid</dt>
          <dd>{money(sale.chargedCents)}</dd>
        </div>
        {sale.soldAt && (
          <div>
            <dt>Paid on</dt>
            <dd>{dayText(sale.soldAt)}</dd>
          </div>
        )}
        {itemRemovedAt && (
          <div>
            <dt>We took the card down</dt>
            <dd>{dayText(itemRemovedAt)}</dd>
          </div>
        )}
      </dl>
      <Button href={`/admin/items/${sale.itemId}`}>Open the card</Button>
    </section>
  );
}

interface SideProps {
  one: DisputeCase;
  side: 'buyer' | 'seller';
  /** The links of the photos are too old. */
  onBroken: () => void;
}

function Side({ one, side, onBroken }: SideProps) {
  const text = side === 'buyer' ? one.note : one.answerNote;
  const photos = one.photos.filter(({ from }) => from === side);
  return (
    <section className="panel stack">
      <h2>{side === 'buyer' ? 'The buyer' : 'The seller'}</h2>
      <AboutPerson person={one[side]} />
      {side === 'seller' && one.answer && <p>{ANSWERS[one.answer]}</p>}
      {text !== null && <p className="admin-typed">{text}</p>}
      <SidePhotos photos={photos} side={side} onBroken={onBroken} />
    </section>
  );
}

function SidePhotos({
  photos,
  side,
  onBroken,
}: {
  photos: readonly DisputePhoto[];
  side: string;
  onBroken: () => void;
}) {
  const ready = photos.flatMap(({ links }) =>
    links ? [{ kind: 'other' as const, large: links.large }] : [],
  );
  if (ready.length === 0) return <p className="muted">No photos.</p>;
  return <Photos name={`what the ${side} shows`} photos={ready} onBroken={onBroken} />;
}

/** What the page of the carrier says has to fit where it was sent. */
function Parcels({ one: { shipments, sentTo } }: { one: DisputeCase }) {
  return (
    <section className="panel stack">
      <h2>Parcels</h2>
      <p>
        The buyer is in {sentTo.city}, {sentTo.region} {sentTo.postalCode}. Compare it with the page
        of the carrier.
      </p>
      {shipments.length === 0 && <p>Nothing was sent.</p>}
      <ul className="stack">
        {shipments.map((parcel) => (
          <li key={parcel.trackingNumber + parcel.shippedAt}>
            <p>
              <b>{parcel.direction === 'to_buyer' ? 'To the buyer' : 'Back to the seller'}</b>, sent{' '}
              {timeText(parcel.shippedAt)}
            </p>
            <p>
              <a
                className="admin-out"
                href={parcel.trackingUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {parcel.carrier.toUpperCase()} {parcel.trackingNumber}
              </a>
            </p>
            {parcel.replacedAt && (
              <p>This number was wrong, and corrected {timeText(parcel.replacedAt)}.</p>
            )}
            {parcel.deliveredAt && (
              <p>
                {parcel.deliveredBy === 'receiver'
                  ? `They said on ${dayText(parcel.deliveredAt)} that it is there.`
                  : `Nobody said that it is there. It counts as delivered since ${dayText(parcel.deliveredAt)}.`}
              </p>
            )}
            {parcel.signatureRequired && <p>With a signature.</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

const BANK_STATES = { open: 'Open', won: 'The bank left it as it is', lost: 'The money went back' };

function BankCases({ one: { bankCases } }: { one: DisputeCase }) {
  return bankCases.map(({ status, amountCents, respondBy, reason }) => (
    <Note
      key={`${status} ${reason} ${amountCents}`}
      kind={status === 'open' ? 'warn' : 'info'}
      text={`The bank of the buyer asked for ${money(amountCents)}. ${BANK_STATES[status]}.${
        status === 'open' && respondBy
          ? ` Answer it in the Stripe Dashboard before ${timeText(respondBy)}.`
          : ''
      }`}
    />
  ));
}

type Decision = 'refund' | 'return' | 'complete';
const ACTS: Record<Decision, { act: string; effect: string }> = {
  refund: {
    act: 'Money back',
    effect: 'The buyer gets all the money back and keeps the card. This is final.',
  },
  return: {
    act: 'Card back first',
    effect:
      'The buyer has some days to send the card back, and sees the address of the seller. Then they get all the money back. If they send nothing, the seller is paid.',
  },
  complete: { act: 'Pay the seller', effect: 'The seller gets the money. This is final.' },
};

function Decide({ one }: { one: DisputeCase }) {
  const [open, setOpen] = useState<Decision>();
  const decisions: Decision[] = one.canReturn
    ? ['refund', 'return', 'complete']
    : ['refund', 'complete'];
  return (
    <section className="stack tight">
      <h2>What do we do?</h2>
      {decisions.map((decision) => (
        <Button key={decision} kind="second" needsConnection onTap={() => setOpen(decision)}>
          {ACTS[decision].act}
        </Button>
      ))}
      <Sheet
        title={open ? ACTS[open].act : ''}
        isOpen={open !== undefined}
        onClose={() => setOpen(undefined)}
      >
        {open && <DecideForm one={one} decision={open} onDone={() => setOpen(undefined)} />}
      </Sheet>
    </section>
  );
}

interface DecideFormProps {
  one: DisputeCase;
  decision: Decision;
  onDone: () => void;
}

function DecideForm({ one, decision, onDone }: DecideFormProps) {
  const [note, setNote] = useState('');
  const decide = useSend('POST /v1/admin/disputes/{disputeId}/decision', { refresh: REFRESH });
  const { act, effect } = ACTS[decision];
  async function send() {
    const { error } = await decide.send({
      path: { disputeId: one.id },
      body: { decision, note },
    });
    if (error !== undefined) return;
    toast('It is decided.');
    onDone();
  }
  return (
    <Form onSend={send} error={decide.error}>
      <p>
        <b>{money(one.sale.chargedCents)}.</b> {effect}
      </p>
      <Field
        label="Why?"
        hint={`Both @${one.buyer.handle} and @${one.seller.handle} read exactly this.`}
        isLong
        isRequired
        maxLength={NOTE_LENGTH}
        value={note}
        onValue={setNote}
        problem={problemsOf(decide.error)('/note')}
      />
      <Refused by={decide} onAgain={send} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={decide.isSending}
        isDisabled={note.trim() === ''}
      >
        {act}
      </Button>
    </Form>
  );
}
