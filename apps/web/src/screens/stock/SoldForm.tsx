'use client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { now } from '../../api/clock.ts';
import { signedInId } from '../../auth/session.ts';
import { askPending, type Hold, holdsOf, useCopy } from '../../offline/copy.ts';
import { type Entry, isSameItem, type ItemRef, type SaleEntry } from '../../offline/entries.ts';
import { changeEntry, keep, useWaiting, whenDone } from '../../offline/waiting.ts';
import type { Cut } from '../../api/schema.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { Button, useIsOffline } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { tellWhatHappened } from './late.ts';
import { PhoneFull } from './PhoneFull.tsx';
import { againOf, isHolding } from './stock.ts';
import { type Place, placeOf, usePresentPlace, Where } from './Where.tsx';
import { YesSold } from './YesSold.tsx';

/** An own card, also one that this phone has not sent yet. */
export interface Sellable {
  item: ItemRef;
  sellerId: string;
  /** An item, or its title when that is all that is known. */
  name: Badged | string;
  photo: string | null;
  cut?: Cut | undefined;
  /** The asking price. */
  priceCents: number | null;
}

interface SoldFormProps {
  sold: Sellable;
  /** The accepted offer, when this is opened from it. Otherwise the form looks for one itself. */
  offer?: Hold;
  /** The API has refused this sale, and it was another card. This one takes its place, with its price, time and show. */
  instead?: SaleEntry;
  /** They leave it as it is. */
  onClose: () => void;
  /** It is kept, and the seller has read that. `entry`: the answer has a question, or something else that they have to know. */
  onDone: (entry?: Entry) => void;
}

/** Nobody waits longer for the newest offers, and then nothing changes any more under the finger. */
const LOOK_MS = 2_000;

/**
 * Who has the card on hold. At first as this phone knows it, which can be ten minutes old, and then as the API says.
 * With an offer it does not matter whether its time is over: the buyer came late, and the card was still there.
 */
function useHold({ item, sellerId }: Sellable, offer: Hold | undefined) {
  const { holds } = useCopy();
  const itemId = 'itemId' in item ? item.itemId : undefined;
  const { call } = useServices();
  const isOffline = useIsOffline();
  const mayAsk = offer === undefined && itemId !== undefined && !isOffline;
  const { data, error, isFetching } = useQuery({
    queryKey: ['GET /v1/deals', 'holds', sellerId],
    enabled: mayAsk,
    queryFn: async () => holdsOf(await askPending(call, sellerId)),
    retry: false, // askPending() does that
  });
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LOOK_MS);
    return () => clearTimeout(timer);
  }, []);
  const [found, setFound] = useState<{ hold: Hold | undefined }>();
  if (found !== undefined) return { ...found, isSure: true };
  const hold =
    offer ?? (data ?? holds).find((one) => one.itemId === itemId && isHolding(one, now()));
  const isSure = !mayAsk || !isFetching || error !== null || isLate;
  if (isSure) setFound({ hold });
  return { hold, isSure };
}

const SOMEBODY = 'somebody';

/** Asks what the API has to know about a sale at the table, and whether it is right: a sale is final. */
export function SoldForm({ sold, offer, instead, onClose, onDone }: SoldFormProps) {
  const { items } = useCopy();
  const waiting = useWaiting();
  const isOffline = useIsOffline();
  const { hold, isSure } = useHold(sold, offer);
  const [firstHold] = useState(hold);
  const present = usePresentPlace();
  const [id] = useState(() => crypto.randomUUID());
  const [buyer, setBuyer] = useState<string>();
  /** Only what somebody has typed. It stays whatever else changes. */
  const [typed, setTyped] = useState<{ cents: number | null | undefined } | undefined>(
    instead && { cents: instead.body.priceCents },
  );
  /** They began before the API had answered. */
  const [isEarly, setEarly] = useState(false);
  const [chosen, setChosen] = useState(instead && placeOf(instead));
  const [isNotKept, setNotKept] = useState(false);
  const [isBusy, setBusy] = useState(false);

  // This hold came up while they typed what somebody has paid. Only they know who that was.
  const isNews = isEarly && hold !== undefined && hold.id !== firstHold?.id;
  // Whoever buys it online is at home. And what was paid for another card says nothing about the hold of this one.
  const mustSayWho = isNews || hold?.channel === 'online' || instead !== undefined;
  const isThere = buyer === SOMEBODY || buyer === hold?.id;
  const chosenBuyer = buyer !== undefined && isThere ? buyer : mustSayWho ? undefined : hold?.id;
  const taken = hold?.id === chosenBuyer ? hold : undefined;
  const cents = typed === undefined ? (taken?.amountCents ?? sold.priceCents) : typed.cents;
  const place = chosen ?? present;
  const makeSale = (priceCents: number, { showId, showName }: Place): SaleEntry => ({
    kind: 'sale',
    id,
    userId: signedInId() ?? '',
    sellerId: sold.sellerId,
    madeAt: new Date().toISOString(),
    title: typeof sold.name === 'string' ? sold.name : cardName(sold.name).spoken,
    state: 'waiting',
    isUnclear: false,
    tries: 0,
    item: sold.item,
    body: {
      priceCents,
      showId,
      soldAt: instead?.body.soldAt ?? new Date(now()).toISOString(), // when it is tapped, and not when it is sent
      ...(taken && { offerId: taken.id }),
    },
    ...(showName !== undefined && { showName }),
  });
  const any = makeSale(0, { showId: null });
  const others = waiting.filter(
    (entry) => entry.id !== id && entry.state !== 'done' && isSameItem(entry, any, waiting),
  );
  const before = others.find((entry) => entry.kind === 'sale');
  const photos = others.filter((entry) => entry.kind === 'photo');

  async function send() {
    if (typeof cents !== 'number' || place === undefined || isBusy) return;
    setNotKept(false);
    setBusy(true);
    const item = items.find((one) => 'itemId' in sold.item && one.id === sold.item.itemId);
    const sale = { ...makeSale(cents, place), ...(item && { again: againOf(item) }) };
    try {
      if (instead === undefined) await keep(sale);
      else if (!(await changeEntry(instead.id, () => sale))) {
        onDone();
        await tellWhatHappened(instead.id);
        return;
      }
    } catch {
      setNotKept(true);
      setBusy(false);
      return;
    }
    // The answer can have a question. Without a connection there is none to wait for.
    const entry = await whenDone(id, isOffline ? 0 : 3_000);
    if (entry.state === 'stuck' || (entry.kind === 'sale' && entry.heldFor)) {
      onDone(entry);
      return;
    }
    if (entry.state === 'waiting') {
      toast('Saved on this phone. It is sent when there is a connection.');
    } else if (entry.kind === 'sale') toast(`Sold for ${money(entry.body.priceCents)}.`);
    onDone();
  }

  return (
    <Form onSend={send}>
      <ul className="rows">
        <CardRow item={sold.name} photo={sold.photo} cut={sold.cut} hasBadges />
      </ul>
      {before?.kind === 'sale' ? (
        <Note
          kind="info"
          text={`You have sold it already on this phone, for ${money(before.body.priceCents)}. It is not sent yet.`}
          action={{ label: 'See what waits', href: '/waiting' }}
        />
      ) : (
        <>
          {hold && (
            <Choice
              legend="Who bought it?"
              value={chosenBuyer}
              onValue={(next) => {
                setBuyer(next);
                if (!isSure) setEarly(true);
              }}
              problem={
                chosenBuyer !== undefined
                  ? undefined
                  : isNews
                    ? 'This card was just put on hold. Choose one.'
                    : 'Please choose one.'
              }
              options={[
                {
                  value: hold.id,
                  label: hold.other.displayName,
                  hint: `@${hold.other.handle}, ${
                    hold.channel === 'online'
                      ? `buys it online for ${money(hold.amountCents)}, not paid yet`
                      : `on hold for ${money(hold.amountCents)}`
                  }`,
                },
                { value: SOMEBODY, label: 'Somebody else' },
              ]}
            />
          )}
          <MoneyField
            label="Sold for"
            isRequired
            cents={cents}
            onCents={(next) => {
              setTyped({ cents: next });
              if (!isSure) setEarly(true);
            }}
          />
          <Where value={place} onValue={setChosen} />
          {photos.length > 0 && (
            <p className="muted">
              {photos.length === 1
                ? '1 photo of it is not sent yet. It is not needed after the sale.'
                : `${photos.length} photos of it are not sent yet. They are not needed after the sale.`}
            </p>
          )}
          {isNotKept && (
            <>
              <Note
                kind="bad"
                text="This phone could not keep it. Do not close the app. Write it down, or try again."
              />
              <PhoneFull />
            </>
          )}
          <div className="stack tight">
            <YesSold
              cents={cents}
              isBusy={isBusy || !isSure}
              isDisabled={(hold !== undefined && chosenBuyer === undefined) || place === undefined}
            />
            <Button kind="second" onTap={onClose}>
              No
            </Button>
          </div>
        </>
      )}
    </Form>
  );
}
