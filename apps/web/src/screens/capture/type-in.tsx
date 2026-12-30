'use client';
import type { Corners } from '@app/domain';
import { shapeOf } from '@app/slab';
import { useEffect, useState } from 'react';

import { ABOUT_ITEMS } from '../../api/about-items.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useSend } from '../../api/use-send.ts';
import { keepItem, keepPhoto } from '../../capture/keep.ts';
import { useReader } from '../../capture/reader.ts';
import type { Shrunk } from '../../capture/shrink.ts';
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
import { type Shop, useCollection, usePayments, useShop } from '../../person.tsx';
import { cardName } from '../../text/card-name.ts';
import { readUnsaved, useUnsavedChoice, writeUnsaved } from '../../unsaved.ts';
import { nameOf } from '../stock/stock.ts';
import './capture.css';
import { type NewCardLeft, newCardForm } from './begin-card.ts';
import { CostField } from './CostField.tsx';
import { isFree } from './free.ts';
import {
  badgeOf,
  type Fields,
  idsOf,
  nameOfWhich,
  readable,
  refusalOf,
  slabOf,
} from './item-draft.ts';
import { SavedCard } from './SavedCard.tsx';
import { SlabFields } from './SlabFields.tsx';
import { Studio } from './Studio.tsx';
import { TakePhotos } from './TakePhotos.tsx';
import { useWhich } from './use-which.ts';
import { WhichCard, WhichFields } from './WhichCard.tsx';
import { WhoCanSee } from './WhoCanSee.tsx';

const CHANGE = 'PATCH /v1/items/{itemId}';
const SIDES = ['front', 'back'] as const;
const FORM = 'new-card';

/** A picture that was just taken, for a card that is not saved yet. */
interface Picture {
  photo: Shrunk;
  url: string;
  corners: Corners | undefined;
}

export default function TypeIn() {
  return <AddCard hasPhotoFirst={false} />;
}

/** Whose the new card is. In a collection sellerId is empty until its first card has arrived. */
type Place = Pick<Shop, 'sellerId' | 'role'> & { isCollection: boolean };

/**
 * A card or a box that has no code, typed in. `hasPhotoFirst`: it begins with the camera. `isForCollection`: it goes into
 * the own collection, for which nobody needs a shop.
 */
export function AddCard({
  hasPhotoFirst,
  isForCollection = false,
}: {
  hasPhotoFirst: boolean;
  isForCollection?: boolean;
}) {
  const shop = useShop();
  const collection = useCollection();
  const [round, setRound] = useState(0);
  const place: Place | undefined = isForCollection
    ? { sellerId: collection?.sellerId ?? '', role: 'owner', isCollection: true }
    : shop && { ...shop, isCollection: false };
  if (place !== undefined) {
    return (
      <NewCard
        key={round}
        place={place}
        hasPhotoFirst={hasPhotoFirst}
        onAnew={() => setRound(round + 1)}
      />
    );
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

const EMPTY: Omit<Fields, 'visibility' | 'ships' | 'inCollection'> = {
  grader: '',
  certNumber: '',
  grade: '',
  serial: '',
  priceCents: null,
  costCents: null,
};

/** What somebody has typed and not saved. */
type Left = NewCardLeft<Picture>;

/** It is on the phone, and the page says what comes next. */
interface Saved {
  entryId: string;
  isAsked: boolean;
  /** The phone had room for the card, and none for its pictures. */
  isWithoutPictures: boolean;
}

function NewCard({
  place: { sellerId, role, isCollection },
  hasPhotoFirst,
  onAnew,
}: {
  place: Place;
  hasPhotoFirst: boolean;
  onAnew: () => void;
}) {
  const form = newCardForm(isCollection ? 'collection' : sellerId);
  const list = isCollection ? '/collection' : '/inventory';
  const back = isCollection ? list : '/sell';
  const isInShown = useCollection()?.isShown ?? false;
  const [left] = useState(() => readUnsaved<Left>(form));
  const isOffline = useIsOffline();
  const payments = usePayments();
  const show = useSend(CHANGE, { refresh: ABOUT_ITEMS });
  const look = useSend('GET /v1/items/{itemId}');
  const [lastSeenBy, setLastSeenBy] = useOwn<Item['visibility']>('seen-by', 'private');
  const [lastShips, setLastShips] = useOwn('ships', false);
  const [isBox, setBox] = useState(left?.isBox ?? false);
  const card = useWhich(undefined, 'search', undefined, left?.card);
  const box = useWhich(undefined, 'box', undefined, left?.box);
  const which = isBox ? box : card;
  const [typed, setTyped] = useState(left?.typed ?? {});
  const [tries, setTries] = useState(0);
  const [isBusy, setBusy] = useState(false);
  const [isNotKept, setNotKept] = useState(false);
  const [saved, setSaved] = useState<Saved>();
  const [pictures, setPictures] = useState(left?.pictures ?? {});
  const hasPictures = Object.keys(pictures).length > 0;
  const [isTaking, setTaking] = useState(hasPhotoFirst && !hasPictures);
  const reader = useReader();
  useEffect(() => {
    const [begun, own] = [{ card: card.begun, box: box.begun }, readable(typed)];
    const isBegun = begun.card !== undefined || begun.box !== undefined || hasPictures;
    /** Nothing but what the page of the card has chosen for them. */
    const isChosen =
      left?.isChosen === true &&
      isBox === left.isBox &&
      typed === left.typed &&
      pictures === left.pictures &&
      which.begun?.picked === (isBox ? left.box : left.card)?.picked;
    const unsaved: Left = { isBox, ...begun, typed: own, pictures, isChosen };
    writeUnsaved(form, isBegun && saved === undefined ? unsaved : undefined);
  });
  useUnsavedChoice(saved?.isAsked === true); // or nobody would ever show it to others
  const value: Fields = {
    ...EMPTY,
    visibility: isCollection ? 'private' : lastSeenBy,
    ships: lastShips,
    inCollection: isCollection,
    ...typed,
  };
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
    const body = isCollection
      ? { ...product }
      : { ...product, priceCents, ...(costCents !== null && { costCents }), ships };
    const name = nameOfWhich(which.which, badgeOf(value));
    const title = typeof name === 'string' ? name : cardName(nameOf(body) ?? name).spoken;
    setBusy(true);
    setNotKept(false);
    let entryId: string;
    let isWithoutPictures = false;
    try {
      ({ id: entryId } = await keepItem({
        sellerId,
        title,
        body,
        ...(isCollection && { isForCollection: true }),
      }));
      // From here on it is there. An error that sent them back to the form would make a second card.
      isWithoutPictures = !isBox && !(await keepPictures(entryId, title));
    } catch {
      setNotKept(true);
      return;
    } finally {
      setBusy(false);
    }
    writeUnsaved(form, undefined); // they may have left the page meanwhile
    if (typed.visibility !== undefined) setLastSeenBy(typed.visibility);
    if (typed.ships !== undefined) setLastShips(typed.ships);
    const isAsked = visibility !== 'private';
    setSaved({ entryId, isAsked, isWithoutPictures });
    if (!isAsked) return;
    await showIt(entryId);
    setSaved({ entryId, isAsked: false, isWithoutPictures });
  }
  /** false: the phone has no room for them. */
  async function keepPictures(entryId: string, title: string): Promise<boolean> {
    const of = { item: { addId: entryId }, sellerId, title };
    try {
      for (const side of SIDES) {
        const taken = pictures[side];
        if (taken) await keepPhoto(of, side, taken.photo.file, taken.corners);
      }
      return true;
    } catch {
      return false;
    }
  }
  /** A request of its own. When the API refuses it, the card is saved all the same. */
  async function showIt(entryId: string, isAlone = false): Promise<void> {
    const entry = await whenDone(entryId, 10_000);
    const itemId = entry.kind === 'add' ? entry.itemId : undefined;
    if (itemId === undefined) return;
    const path = { itemId };
    let { answer: item } = await look.send({ path });
    // Nobody can ship a card without a picture of its front, and that is only just on its way.
    for (let tries = 0; ships && pictures.front && tries < 10; tries += 1) {
      if (item?.photos.some(({ kind, status }) => kind === 'front' && status === 'ready')) break;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      ({ answer: item } = await look.send({ path }));
    }
    if (item === undefined) return;
    const body = { version: item.version, visibility, ...(isAlone && { ships: false }) };
    const { answer } = await show.send({ path, body });
    if (answer !== undefined) await putItem(answer);
  }

  if (saved !== undefined) {
    return (
      <Frame
        title="New card"
        back={back}
        bar={
          <Button kind="main" onTap={onAnew}>
            One more card
          </Button>
        }
      >
        <SavedCard
          entryId={saved.entryId}
          isAsked={saved.isAsked}
          isWithoutPictures={saved.isWithoutPictures}
          show={show}
          isOwner={role === 'owner'}
          onAlone={() => showIt(saved.entryId, true)}
          list={list}
          isInShown={isInShown}
        />
      </Frame>
    );
  }
  return (
    <Frame
      title="New card"
      back={back}
      isFlow
      bar={
        <Button kind="main" isSubmit={FORM} isBusy={isBusy} isDisabled={isEmpty}>
          Save
        </Button>
      }
    >
      <div className="stack narrow">
        {left && !left.isChosen && tries === 0 && (
          <Note
            kind="info"
            text="Not saved yet."
            action={{
              label: 'Start again',
              onTap: () => {
                writeUnsaved(form, undefined);
                onAnew();
              },
            }}
          />
        )}
        {!isCollection && (
          <Chips
            label="What is it?"
            isWrapped
            chips={[
              { label: 'A card', isOn: !isBox, onTap: () => setBox(false) },
              { label: 'A sealed box', isOn: isBox, onTap: () => setBox(true) },
            ]}
          />
        )}
        {!isBox && (
          <section className="panel stack tight" aria-label="Pictures">
            <h2>Pictures</h2>
            {SIDES.some((side) => pictures[side]) && (
              <div className="pictures">
                {SIDES.map((side) => {
                  const taken = pictures[side];
                  if (!taken?.corners) return null;
                  const { photo, url, corners } = taken;
                  return (
                    <figure key={side}>
                      <Studio
                        photo={photo}
                        url={url}
                        reader={reader}
                        corners={corners}
                        shape={value.grader === '' ? 'card' : shapeOf(corners, photo)}
                        width={132}
                      />
                      <figcaption>{side === 'front' ? 'Front' : 'Back'}</figcaption>
                    </figure>
                  );
                })}
              </div>
            )}
            <Button kind="second" icon="camera" onTap={() => setTaking(true)}>
              {pictures.front ? 'Take them again' : 'Take a picture'}
            </Button>
          </section>
        )}
        <WhichCard state={which} slab={badgeOf(value)} />
        {isTaking && (
          <TakePhotos
            of={{ item: { addId: '' }, sellerId, title: 'the card', kind: 'card' }}
            sides={SIDES}
            keep={async (side, photo, corners) => {
              if (side === 'other') return '';
              const url = URL.createObjectURL(photo.file); // for as long as the page is open
              setPictures((present) => ({ ...present, [side]: { photo, url, corners } }));
              return '';
            }}
            onClose={() => setTaking(false)}
          />
        )}
        <Form id={FORM} onSend={save} error={tries}>
          <WhichFields state={which} error={error} isTried={tries > 0} />
          {!isEmpty && (
            <>
              {!isBox && (
                <SlabFields value={value} onChange={update} problems={problemsOf(error)} />
              )}
              {!isCollection && (
                <MoneyField
                  label="Asking price"
                  hint="Empty: buyers see “Ask me”"
                  cents={value.priceCents}
                  onCents={(priceCents) => update({ priceCents })}
                />
              )}
              {!isCollection && role === 'owner' && (
                <CostField
                  isHidden={Number.isInteger(left?.typed.costCents)}
                  cents={value.costCents}
                  onCents={(costCents) => update({ costCents })}
                />
              )}
              {isCollection ? (
                <p className="muted">
                  {isInShown
                    ? 'Everyone sees it in your collection as soon as you save it.'
                    : 'It goes into your collection. Only you see it, until you show the collection.'}
                </p>
              ) : isOffline ? (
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
