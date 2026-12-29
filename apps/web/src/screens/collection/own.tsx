'use client';
import './collection.css';

import { useEffect, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import type { AddEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Badge, CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe, useShop } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { countText } from '../browse/filters.ts';
import { sharePage } from '../browse/Menu.tsx';
import { nameOf } from '../stock/stock.ts';
import { PartOfWatching } from './PartOfWatching.tsx';
import { collectionHref, collectionTitle } from './words.ts';

type Page = Answer<'GET /v1/me/collection'>;
type Card = Page['cards'][number];

/** The worker needs a few seconds for a picture. After two minutes something is wrong, and looking does not help. */
const LOOK_EVERY_MS = 3_000;
const LOOK_FOR_MS = 120_000;
const SHOWN = 'Everyone can see it';

/** The cards that somebody keeps, whether they sell anything or not. */
export default function OwnCollection() {
  const [isMaking, setMaking] = useState(false);
  const [isLate, setLate] = useState(false);
  const list = useList(
    'GET /v1/me/collection',
    {},
    { every: isMaking && !isLate ? LOOK_EVERY_MS : undefined },
  );
  const cards = [
    ...new Map(list.data?.flatMap((page) => page.cards).map((card) => [card.id, card])).values(),
  ];
  const isMakingNow = cards.some(isInWork);
  if (isMakingNow !== isMaking) setMaking(isMakingNow);
  useEffect(() => {
    if (!isMaking) return;
    const timer = setTimeout(() => setLate(true), LOOK_FOR_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [isMaking]);
  const waiting = useWaiting().filter(
    (one): one is AddEntry =>
      one.kind === 'add' && one.isForCollection === true && one.state !== 'done',
  );
  const hasShop = useShop() !== undefined;
  const take = (kind: 'main' | 'second') => (
    <Button kind={kind} icon="camera" href="/collection/new">
      Take a picture
    </Button>
  );
  const unsent = waiting.length > 0 && (
    <ul className="grid">
      {waiting.map((entry) => (
        <Unsent key={entry.id} entry={entry} />
      ))}
    </ul>
  );
  return (
    <Frame title="My collection" under={<PartOfWatching here="/collection" />}>
      <Loaded by={list} shapes="tiles">
        {([page]) =>
          page === undefined || (page.count === 0 && waiting.length === 0) ? (
            <>
              <Empty text="Keep the cards that you are proud of. Take a picture, and it becomes a clean studio picture.">
                {take('main')}
              </Empty>
              <p className="muted center">
                Only you see your collection, until you show it to everyone.
              </p>
            </>
          ) : (
            <div className="stack">
              {page.count > 0 && <State isShown={page.isShown} />}
              <div className="line">
                <p role="status">
                  <b>{countText({ count: page.count + waiting.length, isMore: false })}</b>
                </p>
                {take('second')}
              </div>
              {unsent}
              <ul className="grid">
                {cards.map((card) => (
                  <Tile key={card.id} card={card} />
                ))}
              </ul>
              <More list={list} />
              {hasShop && (
                <p className="muted">
                  A card of your inventory can be here too. Open it there, and switch on “Show it in
                  my collection”.
                </p>
              )}
            </div>
          )
        }
      </Loaded>
      {list.data === undefined && unsent}
    </Frame>
  );
}

const isInWork = ({ photos }: Card) => photos.some(({ status }) => status === 'processing');

/** Who sees it, and the one switch for all of it. */
function State({ isShown }: { isShown: boolean }) {
  const me = useMe();
  const refresh = [
    'GET /v1/me',
    'GET /v1/me/collection',
    'GET /v1/collections/{handle}',
    'GET /v1/listings/{itemId}',
    'GET /v1/sellers/{handle}/ratings',
  ] as const;
  const show = useSend('POST /v1/me/collection/show', { refresh });
  const hide = useSend('POST /v1/me/collection/hide', { refresh });
  const [isAsking, setAsking] = useState(false);
  if (me === undefined) return null; // the app lets nobody in without an account
  const { handle, displayName } = me;
  const page = { name: collectionTitle(displayName), path: collectionHref(handle) };

  async function showIt(): Promise<void> {
    const { error } = await show.send({});
    if (error !== undefined) return;
    setAsking(false);
    toast('Everyone can see your collection now.');
  }
  async function hideIt(): Promise<void> {
    const { error } = await hide.send({});
    if (error === undefined) toast('Only you see your collection now.');
  }
  return (
    <section className="panel stack tight" aria-label="Who can see it">
      <div className="collection-state">
        <div>
          <Icon name={isShown ? 'check' : 'lock'} />
          <div>
            <h2>{isShown ? SHOWN : 'Only you see it'}</h2>
            {isShown && (
              <Link className="out" href={page.path}>
                See it as others do
              </Link>
            )}
          </div>
        </div>
        <div className="collection-ways">
          {isShown ? (
            <>
              <Button kind="main" icon="share" onTap={() => sharePage(page)}>
                Share
              </Button>
              <Button kind="second" isBusy={hide.isSending} onTap={hideIt} needsConnection>
                Hide it
              </Button>
            </>
          ) : (
            <Button kind="main" onTap={() => setAsking(true)} needsConnection>
              Show it to everyone
            </Button>
          )}
        </div>
      </div>
      <Refused by={hide} onAgain={hideIt} />
      <Sheet title="Show your collection?" isOpen={isAsking} onClose={() => setAsking(false)}>
        <div>
          <h3>Everyone sees</h3>
          <ul className="collection-seen">
            <Seen>
              Your name, {displayName}, and your short name, @{handle}
            </Seen>
            <Seen>The pictures of the front and the back of each card</Seen>
            <Seen>What each card is, its grade and its serial number</Seen>
          </ul>
        </div>
        <div>
          <h3>Nobody else ever sees</h3>
          <ul className="collection-seen never">
            <Seen isNever>What a card has cost you</Seen>
            <Seen isNever>Your phone number and your email</Seen>
          </ul>
        </div>
        <p>
          The number on the label of a graded card can be read in its picture. Cards that you add
          later show too. You can hide everything again at any time.
        </p>
        <Refused by={show} onAgain={showIt} />
        <Button kind="main" isBusy={show.isSending} onTap={showIt} needsConnection>
          Show it to everyone
        </Button>
      </Sheet>
    </section>
  );
}

function Seen({ isNever = false, children }: { isNever?: boolean; children: React.ReactNode }) {
  return (
    <li>
      <Icon name={isNever ? 'close' : 'check'} />
      <span>{children}</span>
    </li>
  );
}

/** What its owner has to know about a card before anything else. */
function badgeOf({ removal, visibility, saleState, card, sealedProduct }: Card) {
  if (removal) return <Badge kind="bad">Taken down by us</Badge>;
  if (card === null && sealedProduct === null) return <Badge kind="warn">Only you see it</Badge>;
  if (saleState === 'reserved') return <Badge kind="warn">On hold</Badge>;
  if (visibility === 'teaser') return <Badge>Coming soon</Badge>;
  return visibility !== 'private' && <Badge kind="good">For sale</Badge>;
}

function Tile({ card }: { card: Card }) {
  const isOfShop = useMe()?.sellers.some(({ sellerId }) => sellerId === card.sellerId) ?? false;
  const { line1, line2, line3 } = cardName(card);
  const front = card.photos.find(({ kind, links }) => kind === 'front' && links !== null);
  return (
    <li className="tile collected">
      <Link href={`${isOfShop ? '/inventory' : '/collection'}/${card.id}`}>
        <div className="photo">
          {front || !isInWork(card) ? (
            <Picture src={front?.links?.thumbnail} />
          ) : (
            <div className="none">We are making the picture</div>
          )}
          {badgeOf(card)}
        </div>
        <div className="body">
          <CardBadges of={card} />
          <h2 className="name">{line1}</h2>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
        </div>
      </Link>
    </li>
  );
}

/** A card that only this phone knows so far. */
function Unsent({ entry: { id, title, body } }: { entry: AddEntry }) {
  const known = body.cardId === undefined ? nameOf(body) : undefined;
  const { line1, line2, line3 } = known ? cardName(known) : { line1: title, line2: '', line3: '' };
  return (
    <li className="tile collected">
      <Link href={`/collection/${id}`}>
        <div className="photo">
          <div className="none">Not sent yet</div>
        </div>
        <div className="body">
          {known && <CardBadges of={known} />}
          <h2 className="name">{line1}</h2>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
        </div>
      </Link>
    </li>
  );
}
