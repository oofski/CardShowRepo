'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { type Answer, ApiError } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { signInFirst } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments, useSettings, useWho } from '../../person.tsx';
import { go } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { money, priceText } from '../../text/money.ts';
import { spanText } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';
import { payCardText, Paying, usePaying } from './paying.tsx';
import { chargeOf, readTerms, SELLER_SHIPS, ShippingTerms } from './Terms.tsx';
import { WATCH_MS } from './watched.ts';

type Listing = Answer<'GET /v1/listings/{itemId}'>;

interface OfferSheetProps {
  listing: Listing;
  /** Typed before the person had to sign in, see takeWish(). */
  amountCents?: number;
  isOpen: boolean;
  onClose: () => void;
}

/** Makes an offer, and opens its page afterwards. */
export function OfferSheet({ isOpen, onClose, ...form }: OfferSheetProps) {
  return (
    <Sheet title="Make offer" isOpen={isOpen} onClose={onClose}>
      <OfferForm {...form} />
    </Sheet>
  );
}

const LISTING = 'GET /v1/listings/{itemId}';
const FORM = 'offer';

/** Whether somebody can meet the seller now. */
const isAtShow = ({ booths }: Listing): boolean =>
  booths.some(({ show }) => Date.parse(show.startsAt) <= now() && now() < Date.parse(show.endsAt));
/** What has to be the same for an offer to mean what the person thinks. */
const termsOfSale = ({ price, isOnHold }: Listing) => `${priceText(price)} ${isOnHold}`;

function OfferForm({
  listing: given,
  amountCents,
}: Pick<OfferSheetProps, 'listing' | 'amountCents'>) {
  // As it was when this person began. The page behind the sheet hears of a change too.
  const [opened] = useState(given);
  const { call } = useServices();
  const queries = useQueryClient();
  const who = useWho();
  const payments = usePayments();
  const times = useSettings()?.times;
  const input = { path: { itemId: opened.id } };
  // It can cost less by now, or somebody else has it, while this person thinks about an amount.
  const asked = useAnswer(LISTING, input, { every: WATCH_MS });
  const listing = asked.data ?? given;
  const { cents: priceCents } = listing.price;

  const canMeet = isAtShow(listing);
  const canSend = payments && listing.ships;
  const [wanted, setWanted] = useState<'booth' | 'online'>();
  const channel = wanted ?? (canSend && !canMeet ? 'online' : 'booth');
  const isOnline = channel === 'online';
  const isIn = who.state === 'account';
  const [cents, setCents] = useState<number | null | undefined>(amountCents ?? null);
  const [terms, setTerms] = useState(SELLER_SHIPS);
  const paying = usePaying(isOnline && isIn ? 'now' : 'skip');
  const offer = useSend('POST /v1/items/{itemId}/offers', { refresh: ['GET /v1/deals'] });
  const problems = problemsOf(offer.error);
  const [isLooking, setLooking] = useState(false);
  const [gone, setGone] = useState<ApiError>();
  const isHere = useIsHere();

  /** False when it is not what the person sees. Then the page says so, and they tap once more. */
  async function isStillSo(): Promise<boolean> {
    try {
      const fresh = await queries.fetchQuery<Listing>({
        queryKey: [LISTING, input],
        queryFn: () => call(LISTING, input),
        staleTime: 0,
      });
      return termsOfSale(fresh) === termsOfSale(listing);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === 'not_found') setGone(error);
      return error.code !== 'not_found'; // the offer itself then says what is wrong
    }
  }

  const read = readTerms(terms);
  async function send() {
    if (typeof cents !== 'number' || (isOnline && read === undefined)) return;
    if (who.state === 'nobody' || who.state === 'no_account') {
      const here = location.pathname + location.search;
      go(signInFirst(here, { what: 'offer', itemId: listing.id, amountCents: cents }));
      return;
    }
    setLooking(true);
    const isSame = await isStillSo().finally(() => setLooking(false));
    if (!isSame || !isHere.current) return;
    const online = { ...read, ...(paying.card && { paymentMethodId: paying.card.id }) };
    const { answer } = await offer.send({
      path: { itemId: listing.id },
      body: { clientId: offer.clientId, channel, amountCents: cents, ...(isOnline && online) },
    });
    if (answer === undefined) return;
    toast('Offer sent.');
    if (isHere.current) go(`/deals/offers/${answer.id}`);
  }

  const isTooHigh = typeof cents === 'number' && priceCents !== null && cents > priceCents;
  const { card } = paying;
  const total = chargeOf(cents, read);
  return (
    <div className="stack">
      <Form id={FORM} onSend={send} error={offer.error}>
        <Changed from={opened} to={listing} />
        {canMeet && canSend && (
          <Choice
            legend="How do you want to buy it?"
            value={channel}
            onValue={setWanted}
            options={[
              {
                value: 'booth',
                label: 'I am at the show',
                hint: 'You pay the seller at the table',
              },
              { value: 'online', label: 'Send it to me', hint: 'You pay with your card' },
            ]}
          />
        )}
        <MoneyField
          label="Your offer"
          isRequired
          cents={cents}
          onCents={setCents}
          problem={
            isTooHigh
              ? `The price is ${money(priceCents)}. An offer cannot be higher.`
              : problems('/amountCents')
          }
        />
        {priceCents !== null && (
          <Button onTap={() => setCents(priceCents)}>Offer the full {money(priceCents)}</Button>
        )}
        {isOnline && (
          <ShippingTerms
            you="buyer"
            terms={terms}
            onTerms={setTerms}
            problem={problems('/shippingCents')}
          />
        )}
      </Form>
      {isOnline && isIn && <Paying by={paying} />}
      <p className="muted">
        {isOnline
          ? `Nothing is charged until the seller says yes. They have ${spanText(times?.onlineOfferMinutes)}.`
          : `You pay the seller at the table. Nothing is held until they say yes. They have ${spanText(times?.boothOfferMinutes)}.`}
      </p>
      {isOnline && card && total !== undefined && (
        <p>
          When the seller says yes, your {payCardText(card)} is charged <b>{money(total)}</b> at
          once.
        </p>
      )}
      {gone !== undefined && <Note kind="bad" text="This card is not for sale any more." />}
      <Refused by={offer} values={{ price: priceText(listing.price) }} onAgain={send} />
      {offer.error?.code === 'offer_open' && <OpenOffer itemId={listing.id} />}
      {!listing.isOnHold && gone === undefined && (
        <Button
          kind="main"
          isSubmit={FORM}
          isBusy={isLooking || offer.isSending}
          isDisabled={isTooHigh || (isOnline && isIn && !paying.isReady)}
          needsConnection
        >
          Send offer{typeof cents === 'number' && `: ${money(cents)}`}
        </Button>
      )}
    </div>
  );
}

/** What is different from when the sheet was opened. */
function Changed({ from, to }: { from: Listing; to: Listing }) {
  if (to.isOnHold) {
    return (
      <Note
        kind="warn"
        text="Somebody has this card on hold right now. When it is free again, you can send your offer here."
      />
    );
  }
  const [before, after] = [priceText(from.price), priceText(to.price)];
  if (before === after) return null;
  return <Note kind="warn" text={`The price has changed: ${after} now, ${before} before.`} />;
}

/** The way to the offer that this person has made for the same card. */
function OpenOffer({ itemId }: { itemId: string }) {
  const { data } = useAnswer('GET /v1/deals', {
    query: { tab: 'pending', as: 'buyer', limit: 100 },
  });
  const found = data?.deals.find((offer) => offer.itemId === itemId);
  return found ? <Button href={`/deals/offers/${found.id}`}>Open your offer</Button> : null;
}
