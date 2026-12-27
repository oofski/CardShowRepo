'use client';
import { useEffect, useRef, useState } from 'react';

import { now } from '../../api/clock.ts';
import type { Answer } from '../../api/call.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { signedInId } from '../../auth/session.ts';
import { type Hold, holdsOf, useCopy } from '../../offline/copy.ts';
import { type Entry, isSameItem, type ItemRef, type SaleEntry } from '../../offline/entries.ts';
import { keep, useWaiting, whenDone } from '../../offline/waiting.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { Button, useIsOffline } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Choice } from '../../parts/Choice.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Note } from '../../parts/Note.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { againOf } from './stock.ts';
import { Trouble } from './Trouble.tsx';
import { type Place, usePresentPlace, Where } from './Where.tsx';

/** An own card, also one that this phone has not sent yet. */
export interface Sellable {
  item: ItemRef;
  sellerId: string;
  /** An item, or its title when that is all that is known. */
  name: Badged | string;
  photo: string | null;
  /** The asking price. */
  priceCents: number | null;
}

interface SoldSheetProps {
  sold: Sellable;
  /** The accepted offer, when this is opened from it. Otherwise the sheet looks for one itself. */
  offer?: Answer<'GET /v1/deals'>['deals'][number];
  isOpen: boolean;
  onClose: () => void;
}

/** Says that a card was sold at the table, also without a connection. It always asks, because a sale is final. */
export function SoldSheet({ isOpen, onClose, ...props }: SoldSheetProps) {
  return (
    <Sheet title="Sold" isOpen={isOpen} onClose={onClose}>
      <SoldForm {...props} onClose={onClose} />
    </Sheet>
  );
}

/** Nobody waits longer for the newest offers, and then nothing changes any more under the finger. */
const LOOK_MS = 2_000;

/** Who has the card on hold. undefined as long as we ask: the copy on the phone can be ten minutes old. */
function useHold({ item, sellerId }: Sellable, offer: Hold | undefined): Hold | null | undefined {
  const { holds } = useCopy();
  const itemId = 'itemId' in item ? item.itemId : undefined;
  const isOffline = useIsOffline();
  const mayAsk = offer === undefined && itemId !== undefined && !isOffline;
  const query = { tab: 'pending', as: 'seller', sellerId, limit: 100 } as const;
  const { data, error } = useAnswer('GET /v1/deals', mayAsk ? { query } : 'skip');
  const [isLate, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), LOOK_MS);
    return () => clearTimeout(timer);
  }, []);
  const [found, setFound] = useState<Hold | null>();
  if (found !== undefined) return found;
  if (mayAsk && data === undefined && error === null && !isLate) return undefined;
  const all = data === undefined ? holds : holdsOf(data.deals);
  const hold = offer ?? all.find((one) => one.itemId === itemId) ?? null;
  setFound(hold);
  return hold;
}

const SOMEBODY = 'somebody';

function SoldForm({ sold, offer, onClose }: Omit<SoldSheetProps, 'isOpen'>) {
  const { items } = useCopy();
  const waiting = useWaiting();
  const isOffline = useIsOffline();
  const hold = useHold(sold, offer);
  const present = usePresentPlace();
  const [id] = useState(() => crypto.randomUUID());
  const [buyer, setBuyer] = useState<string>();
  /** Only what somebody has typed. */
  const [typed, setTyped] = useState<{ cents: number | null | undefined }>();
  const [chosen, setChosen] = useState<Place>();
  const [isNotKept, setNotKept] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [answered, setAnswered] = useState<Entry>();
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);

  const isHolder = hold ? (buyer ?? hold.id) === hold.id : false;
  const cents =
    typed === undefined ? (isHolder && hold ? hold.amountCents : sold.priceCents) : typed.cents;
  const place = chosen ?? present;
  const makeSale = (priceCents: number): SaleEntry => ({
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
      showId: place.showId,
      soldAt: new Date(now()).toISOString(), // when it is tapped, and not when it is sent
      ...(isHolder && hold && { offerId: hold.id }),
    },
    ...(place.showName !== undefined && { showName: place.showName }),
  });
  const others = waiting.filter(
    (entry) => entry.id !== id && entry.state !== 'done' && isSameItem(entry, makeSale(0), waiting),
  );
  const before = others.find((entry) => entry.kind === 'sale');
  const photos = others.filter((entry) => entry.kind === 'photo');

  async function send() {
    if (typeof cents !== 'number' || isBusy) return;
    setNotKept(false);
    setBusy(true);
    const item = items.find((one) => 'itemId' in sold.item && one.id === sold.item.itemId);
    try {
      await keep({ ...makeSale(cents), ...(item && { again: againOf(item) }) });
    } catch {
      setNotKept(true);
      setBusy(false);
      return;
    }
    // The answer can have a question. Without a connection there is none to wait for.
    const entry = await whenDone(id, isOffline ? 0 : 3_000);
    if (entry.state === 'stuck' || (entry.kind === 'sale' && entry.heldFor)) {
      setAnswered(entry);
      return;
    }
    if (entry.state === 'waiting') {
      toast('Saved on this phone. It is sent when there is a connection.');
    } else if (entry.kind === 'sale') toast(`Sold for ${money(entry.body.priceCents)}.`);
    if (!isGone.current) onClose();
  }

  if (answered !== undefined) {
    const latest = waiting.find((entry) => entry.id === id) ?? answered;
    return (
      <>
        <ul className="rows">
          <CardRow item={sold.name} photo={sold.photo} hasBadges />
        </ul>
        {latest.kind === 'sale' && latest.state === 'done' && (
          <Note kind="good" text={`Sold for ${money(latest.body.priceCents)}.`} />
        )}
        <Trouble entry={latest} onDone={onClose} />
      </>
    );
  }
  return (
    <Form onSend={send}>
      <ul className="rows">
        <CardRow item={sold.name} photo={sold.photo} hasBadges />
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
              value={buyer ?? hold.id}
              onValue={(next) => {
                setBuyer(next);
                setTyped(undefined);
              }}
              options={[
                {
                  value: hold.id,
                  label: hold.other.displayName,
                  hint: `@${hold.other.handle}, on hold for ${money(hold.amountCents)}`,
                },
                { value: SOMEBODY, label: 'Somebody else' },
              ]}
            />
          )}
          <MoneyField
            key={isHolder ? 'hold' : 'asking'}
            label="Sold for"
            isRequired
            cents={cents}
            onCents={(next) => setTyped({ cents: next })}
          />
          <Where value={place} onValue={setChosen} />
          {photos.length > 0 && (
            <p className="muted">
              {photos.length === 1
                ? '1 photo of it is not sent yet. It is not needed after the sale.'
                : `${photos.length} photos of it are not sent yet. They are not needed after the sale.`}
            </p>
          )}
          <p>
            This cannot be taken back.
            {isOffline && ' You can still change it until it is sent.'}
          </p>
          {isNotKept && (
            <Note
              kind="bad"
              text="This phone could not keep it. Do not close the app. Write it down, or try again."
            />
          )}
          <div className="stack tight">
            <Button kind="main" isSubmit isBusy={isBusy || hold === undefined}>
              Yes, sold{typeof cents === 'number' && ` for ${money(cents)}`}
            </Button>
            <Button kind="second" onTap={onClose}>
              No
            </Button>
          </div>
        </>
      )}
    </Form>
  );
}
