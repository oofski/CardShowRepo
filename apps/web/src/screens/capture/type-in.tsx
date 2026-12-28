'use client';
import { useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { keepItem } from '../../capture/keep.ts';
import { useOwn } from '../../kept.ts';
import { type Item, putItem } from '../../offline/copy.ts';
import { whenDone } from '../../offline/waiting.ts';
import { Button, useIsOffline } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { MoneyField } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Note } from '../../parts/Note.tsx';
import { type Shop, usePayments, useShop } from '../../person.tsx';
import { cardName } from '../../text/card-name.ts';
import { nameOf } from '../stock/stock.ts';
import './capture.css';
import { CostField } from './CostField.tsx';
import { isFree } from './free.ts';
import { badgeOf, type Fields, idsOf, nameOfWhich, refusalOf, slabOf } from './item-draft.ts';
import { SavedCard } from './SavedCard.tsx';
import { SlabFields } from './SlabFields.tsx';
import { useWhich } from './use-which.ts';
import { WhichCard, WhichFields } from './WhichCard.tsx';
import { WhoCanSee } from './WhoCanSee.tsx';

const CHANGE = 'PATCH /v1/items/{itemId}';
const FORM = 'new-card';

/** A card or a box that has no code, typed in. */
export default function TypeIn() {
  const shop = useShop();
  const [round, setRound] = useState(0);
  if (shop !== undefined) {
    return <NewCard key={round} shop={shop} onNext={() => setRound(round + 1)} />;
  }
  return (
    <Frame title="New card" back="/sell">
      <Empty text="Open your shop first. It is free.">
        <Button kind="main" href="/sell">
          Open my shop
        </Button>
      </Empty>
    </Frame>
  );
}

const EMPTY: Omit<Fields, 'visibility' | 'ships'> = {
  grader: '',
  certNumber: '',
  grade: '',
  serial: '',
  priceCents: null,
  costCents: null,
};

/** It is on the phone, and the page says what comes next. */
interface Saved {
  entryId: string;
  isAsked: boolean;
}

function NewCard({ shop: { sellerId, role }, onNext }: { shop: Shop; onNext: () => void }) {
  const isOffline = useIsOffline();
  const payments = usePayments();
  const show = useSend(CHANGE, { refresh: ABOUT_ITEMS });
  const look = useSend('GET /v1/items/{itemId}');
  const [lastSeenBy, setLastSeenBy] = useOwn<Item['visibility']>('seen-by', 'private');
  const [lastShips, setLastShips] = useOwn('ships', false);
  const [isBox, setBox] = useState(false);
  const card = useWhich(undefined, 'search');
  const box = useWhich(undefined, 'box');
  const which = isBox ? box : card;
  const [typed, setTyped] = useState<Partial<Fields>>({});
  const [tries, setTries] = useState(0);
  const [isBusy, setBusy] = useState(false);
  const [isNotKept, setNotKept] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  const value: Fields = { ...EMPTY, visibility: lastSeenBy, ships: lastShips, ...typed };
  // Only the API can show it to others.
  const visibility = isOffline ? 'private' : value.visibility;
  const ships = payments && value.ships;
  const isEmpty = which.which === undefined && !which.isMissing;
  const update = (change: Partial<Fields>) => setTyped({ ...typed, ...change });

  const slab = isBox ? null : slabOf(value);
  const serial = isBox ? '' : value.serial.trim();
  const product = which.which && {
    ...idsOf(which.which),
    ...(slab && { slab }),
    ...(serial !== '' && { serial }),
  };
  const refusal = product && refusalOf(product);
  const error = tries > 0 ? refusal : undefined;

  async function save(): Promise<void> {
    setTries(tries + 1);
    const { priceCents, costCents } = value;
    if (isBusy || which.which === undefined || refusal) return;
    if (priceCents === undefined || costCents === undefined) return;
    if (priceCents === 0 && !(await isFree())) return;
    const body = { ...product, priceCents, ...(costCents !== null && { costCents }), ships };
    const name = nameOfWhich(which.which, badgeOf(value));
    const title = typeof name === 'string' ? name : cardName(nameOf(body) ?? name).spoken;
    setBusy(true);
    setNotKept(false);
    let entryId: string;
    try {
      ({ id: entryId } = await keepItem({ sellerId, title, body }));
    } catch {
      setNotKept(true);
      return;
    } finally {
      setBusy(false);
    }
    if (typed.visibility !== undefined) setLastSeenBy(typed.visibility);
    if (typed.ships !== undefined) setLastShips(typed.ships);
    const isAsked = visibility !== 'private';
    setSaved({ entryId, isAsked });
    if (!isAsked) return;
    await showIt(entryId);
    setSaved({ entryId, isAsked: false });
  }
  /** A request of its own. When the API refuses it, the card is saved all the same. */
  async function showIt(entryId: string, isAlone = false): Promise<void> {
    const entry = await whenDone(entryId, 10_000);
    const itemId = entry.kind === 'add' ? entry.itemId : undefined;
    if (itemId === undefined) return;
    const path = { itemId };
    const { answer: item } = await look.send({ path });
    if (item === undefined) return;
    const body = { version: item.version, visibility, ...(isAlone && { ships: false }) };
    const { answer } = await show.send({ path, body });
    if (answer !== undefined) await putItem(answer);
  }

  if (saved !== undefined) {
    return (
      <Frame
        title="New card"
        back="/sell"
        bar={
          <Button kind="main" onTap={onNext}>
            One more card
          </Button>
        }
      >
        <SavedCard
          entryId={saved.entryId}
          isAsked={saved.isAsked}
          show={show}
          isOwner={role === 'owner'}
          onAlone={() => showIt(saved.entryId, true)}
        />
      </Frame>
    );
  }
  return (
    <Frame
      title="New card"
      back="/sell"
      isFlow
      bar={
        <Button kind="main" isSubmit={FORM} isBusy={isBusy} isDisabled={isEmpty}>
          Save
        </Button>
      }
    >
      <div className="stack narrow">
        <Chips
          label="What is it?"
          isWrapped
          chips={[
            { label: 'A card', isOn: !isBox, onTap: () => setBox(false) },
            { label: 'A sealed box', isOn: isBox, onTap: () => setBox(true) },
          ]}
        />
        <WhichCard state={which} slab={badgeOf(value)} />
        <Form id={FORM} onSend={save} error={tries}>
          <WhichFields state={which} error={error} isTried={tries > 0} />
          {!isEmpty && (
            <>
              {!isBox && (
                <SlabFields value={value} onChange={update} problems={problemsOf(error)} />
              )}
              <MoneyField
                label="Asking price"
                hint="Empty: buyers see “Ask me”"
                cents={value.priceCents}
                onCents={(priceCents) => update({ priceCents })}
              />
              {role === 'owner' && (
                <CostField
                  isHidden={false}
                  cents={value.costCents}
                  onCents={(costCents) => update({ costCents })}
                />
              )}
              {isOffline ? (
                <p>
                  Buyers do not see it yet. You can show it to others when there is a connection.
                </p>
              ) : (
                <WhoCanSee
                  sellerId={sellerId}
                  value={value.visibility}
                  onValue={(seenBy) => update({ visibility: seenBy })}
                  ships={value.ships}
                  onShips={(next) => update({ ships: next })}
                />
              )}
            </>
          )}
          {isNotKept && (
            <Note
              kind="bad"
              text="This phone could not keep it. It may be full. Do not close the app, and try again."
            />
          )}
        </Form>
      </div>
    </Frame>
  );
}
