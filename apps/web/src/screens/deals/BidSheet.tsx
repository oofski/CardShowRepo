'use client';
import { useState } from 'react';

import type { Answer, Input } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import type { Bid } from '../../api/schema.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { stepFor } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useSettings, useWho } from '../../person.tsx';
import { go } from '../../router.tsx';
import { gradeText } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { bidState, spanText } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';
import { payCardText, Paying, usePaying } from './paying.tsx';

type About =
  | { cardId: string; slab: NonNullable<Input<'POST /v1/bids'>['body']['slab']> }
  | { sealedProductId: string };

interface BidSheetProps {
  /** A card needs a slab: a bid is for exactly one grade. A box has none. */
  about: About;
  /** The open bid of this person for the same thing, which the new one replaces. */
  replaces?: Answer<'GET /v1/bids'>['bids'][number];
  isOpen: boolean;
  onClose: () => void;
}

/** Places a bid. Only with payments on. */
export function BidSheet({ isOpen, onClose, ...form }: BidSheetProps) {
  return (
    <Sheet
      title={form.replaces ? 'Change your bid' : 'Place bid'}
      isOpen={isOpen}
      onClose={onClose}
    >
      <BidForm {...form} onDone={onClose} />
    </Sheet>
  );
}

const FORM = 'bid';

/** Whether a bid is for the same thing. */
const isFor = (about: About) => (bid: Bid) =>
  'cardId' in about
    ? bid.cardId === about.cardId && gradeText(bid.slab) === gradeText(about.slab)
    : bid.sealedProductId === about.sealedProductId;

function BidForm({
  about,
  replaces: given,
  onDone,
}: Pick<BidSheetProps, 'about' | 'replaces'> & { onDone: () => void }) {
  const isIn = useWho().state === 'account';
  const bidMinutes = useSettings()?.times.bidMinutes;
  // Somebody can have only one for the same thing, so a second one takes its place.
  const known = useAnswer('GET /v1/bids', isIn ? { query: { tab: 'open', limit: 100 } } : 'skip')
    .data?.bids;
  const replaces = given ?? known?.find(isFor(about));
  // All of them are with a name, or all without one.
  const usual = (replaces ?? known?.[0])?.isAnonymous;
  const [chosen, setChosen] = useState<'name' | 'anonymous'>();
  const name = chosen ?? (usual === undefined ? undefined : usual ? 'anonymous' : 'name');
  const [isAsked, setAsked] = useState(false);
  const [cents, setCents] = useState<number | null | undefined>(given?.amountCents ?? null);
  const paying = usePaying(isIn ? 'now' : 'skip');
  const { card } = paying;
  const place = useSend('POST /v1/bids', {
    refresh: ['GET /v1/bids', 'GET /v1/cards/{cardId}/market', 'GET /v1/boxes/{boxId}/market'],
  });
  // The copy that costs less.
  const forLess = place.error?.code === 'listed_for_less' && place.error.details?.[0]?.issue;
  const isHere = useIsHere();

  async function send() {
    if (typeof cents !== 'number') return;
    if (!isIn) {
      go(stepFor('/sign-in', location.pathname + location.search));
      return;
    }
    setAsked(true);
    if (name === undefined || card === undefined) return;
    const { answer } = await place.send({
      body: {
        clientId: place.clientId,
        ...about,
        amountCents: cents,
        isAnonymous: name === 'anonymous',
        paymentMethodId: card.id,
        ...(replaces && { replacesBidId: replaces.id }),
      },
    });
    if (answer === undefined) return;
    // After a lost answer the same bid typed again brings what the first one has come to, see unanswered.ts.
    toast(
      answer.status === 'open'
        ? `Your bid is there: ${money(answer.amountCents)}`
        : `Your bid had arrived before. ${bidState(answer, now(), true).text}`,
    );
    if (isHere.current) onDone();
  }

  const what = 'cardId' in about ? `one copy in ${gradeText(about.slab)}` : 'one sealed box';
  return (
    <div className="stack">
      <Form id={FORM} onSend={send} error={place.error}>
        {replaces && (
          <Note
            kind="info"
            text={`You bid ${money(replaces.amountCents)} for this. The new bid takes its place.`}
          />
        )}
        <MoneyField
          label="Your bid"
          isRequired
          hint="All that you pay. The seller pays for shipping."
          cents={cents}
          onCents={setCents}
          problem={problemsOf(place.error)('/amountCents')}
        />
        <Choice
          legend="Who can see that it is you?"
          value={name}
          onValue={setChosen}
          problem={isAsked && name === undefined ? 'Please choose one.' : undefined}
          options={[
            { value: 'name', label: 'Everyone', hint: 'Your name stands next to the bid' },
            {
              value: 'anonymous',
              label: 'Only the seller, when they say yes',
              hint: 'Others read “Anonymous”',
            },
          ]}
        />
      </Form>
      {isIn && <Paying by={paying} />}
      <p>
        You promise to buy {what}
        {typeof cents === 'number' && ` for ${money(cents)}`}. When a seller says yes, your{' '}
        {card ? payCardText(card) : 'card'} is charged at once. The seller chooses which copy. It
        lasts {spanText(bidMinutes)}. The seller then learns your name.
      </p>
      <Refused by={place} onAgain={send} />
      {forLess && <Button href={`/items/${forLess}`}>Look at that one</Button>}
      <Button
        kind="main"
        isSubmit={FORM}
        isBusy={place.isSending}
        isDisabled={isIn && !paying.isReady}
        needsConnection
      >
        Place bid{typeof cents === 'number' && `: ${money(cents)}`}
      </Button>
    </div>
  );
}
