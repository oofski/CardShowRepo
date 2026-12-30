'use client';
import './home.css';

import { type ComponentProps, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { mayPass } from '../../api/repeat.ts';
import type { Listing } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { later } from '../../later.ts';
import { Brand } from '../../look/Brand.tsx';
import { Button } from '../../parts/Button.tsx';
import { findFocus, Frame, LookUp, PersonIcons, useIsWide } from '../../parts/Frame.tsx';
import { Loading, Old } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { SideChip } from '../../parts/Side.tsx';
import { useMe, useWho } from '../../person.tsx';
import { go, Link } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { useAccountFirst, useWish } from '../browse/account-first.ts';
import { addressWith } from '../browse/filters.ts';
import { useWatched, WATCH_MS } from '../deals/watched.ts';
import { NewTerms } from '../people/Legal.tsx';
import { Favorites } from './Favorites.tsx';
import { copiesHref, isSameCopy, type Move, moveOf, type Watched } from './moves.ts';
import { One } from './One.tsx';
import { Fresh, Shelf, type Shown } from './Shelf.tsx';
import { ShowLine } from './ShowNow.tsx';
import { Waits } from './Waits.tsx';
import { isRunning } from './waits.ts';

const useWantSheet = later(() => import('../browse/WantSheet.tsx'));

/**
 * No other page of a phone shows the logo, and only the style knows its address. So a phone without our service worker would
 * ask for it when this page opens for the first time, perhaps without a connection. This file is there before. A test reads
 * it without a browser.
 */
if (typeof Image === 'function') {
  new Image().src = new URL('../../../logo/logo-cobalt.svg', import.meta.url).href;
}

/** For how long the page can show what it knows from before. */
const GOOD_FOR_MS = 15_000;
/** As many favorites as stand beside each other on a computer. */
const FAVORITES = {
  query: { what: 'items', sort: 'moved', market: 'true', limit: 4 },
} as const;
/** Some of them can be the own cards of this person, or cards that they watch already. */
const NEWEST = { query: { sort: 'newest', limit: 12 } } as const;
/** Less than that is no row of what people want. */
const FEWEST_WANTED = 3;

/** An answer has come, or none does for now. */
const isSettled = ({ data, error }: Asked<unknown>) => data !== undefined || error !== null;

/**
 * Where a buyer begins, and somebody who only looks around: what waits for them, what has become of the cards that they
 * watch, what other people want, and the show. A part without anything in it is not there.
 */
export default function Home() {
  const who = useWho();
  const isWide = useIsWide();
  const { app } = useServices();
  return (
    <Frame
      title="Home"
      hasOwnTitle
      {...(!isWide && {
        top: (
          <div className="home-top">
            <Brand appName={app.appName} />
            <SideChip />
          </div>
        ),
        icons: <PersonIcons hasSide={false} />,
      })}
    >
      <div className="home">
        {!isWide && (
          <SearchField
            label="Search cards"
            placeholder="Player, set or number"
            value=""
            onSearch={(q) => q !== '' && go(addressWith('/cards', { q }))}
          >
            <LookUp />
          </SearchField>
        )}
        {who.state === 'loading' ? (
          <>
            <NoTitle />
            <Loading onAgain={who.reload} />
          </>
        ) : (
          <Parts />
        )}
      </div>
    </Frame>
  );
}

/** As long as nobody knows with what the page begins. */
const NoTitle = () => (
  <h1 className="sr" tabIndex={-1}>
    Home
  </h1>
);

function Parts() {
  const isIn = useWho().state === 'account';
  const waiting = useWatched(
    'GET /v1/me/waiting',
    isIn ? {} : 'skip',
    (known) => (isRunning(known) ? WATCH_MS : undefined),
    GOOD_FOR_MS,
  );
  const favorites = useAnswer('GET /v1/follows', isIn ? FAVORITES : 'skip');
  const follows = favorites.data?.follows;
  const began = useBegan(isIn ? follows : []);
  const cards = useCards(began, !isIn || (isSettled(waiting) && isSettled(favorites)));

  const waits = waiting.data;
  const hasWaits = (waits?.count ?? 0) > 0;
  // What is only watched is never larger than what runs out, and it does not grow under a finger when that is over.
  const [hasWaited, setHasWaited] = useState(false);
  if (hasWaits && !hasWaited) setHasWaited(true);
  const held = new Map(
    (waits?.offers ?? []).flatMap((offer) =>
      offer.you === 'buyer' && offer.hold?.isActive && offer.itemId !== null
        ? [[offer.itemId, offer] as const]
        : [],
    ),
  );
  const known =
    follows && new Map(follows.flatMap(({ listing }) => (listing ? [[listing.id, listing]] : [])));
  useEnded(held, (itemId) => {
    // The card is for sale again, or sold. Until then its favorite would say that somebody else has it.
    if (known?.has(itemId)) favorites.reload();
  });

  useLayoutEffect(findFocus); // the title is another one with each part that comes

  // From here on the parts in their order. The first of them has the title of the page.
  const isTopOpen = isIn && !isSettled(waiting);
  const isMiddleOpen = isIn && !isSettled(favorites);
  const isNew = began?.kind === 'none';
  const watched = isTopOpen || isNew || began === undefined ? [] : (follows ?? []);
  const hasMiddle = watched.length > 0;
  const hasEnd = !isTopOpen && !isMiddleOpen && cards.shown.length > 0;
  const isOver = !isTopOpen && !isMiddleOpen && cards.isSettled;
  return (
    <>
      {!hasWaits && !hasMiddle && !hasEnd && <NoTitle />}
      <NewTerms />
      <Problems all={[waiting, favorites, ...cards.asked]} />
      {waits && (
        <Waits by={waiting} data={waits} known={isMiddleOpen ? undefined : (known ?? NONE)} />
      )}
      {hasMiddle && (
        <Watching
          isOne={began?.kind === 'one' && !hasWaited}
          follows={watched}
          held={held}
          isFirst={!hasWaits}
          onBroken={favorites.reload}
        />
      )}
      {hasEnd && (
        <Cards
          cards={cards.shown}
          isNew={isNew}
          isFirst={!hasWaits && !hasMiddle}
          onBroken={cards.reload}
        />
      )}
      {!isOver && <Loading shapes={isTopOpen ? 'page' : 'rows'} />}
      {isOver && (isNew || cards.shown.length === 0) && (
        <Invitation hasCards={cards.shown.length > 0} />
      )}
      {isOver && (
        <div className="only-narrow home-end">
          <ShowLine />
        </div>
      )}
    </>
  );
}
const NONE: ReadonlyMap<string, Listing> = new Map();

/** Tells of each hold for this person that is not there any more. */
function useEnded(held: ReadonlyMap<string, unknown>, onEnd: (itemId: string) => void): void {
  const before = useRef(held);
  useEffect(() => {
    const ended = [...before.current.keys()].filter((itemId) => !held.has(itemId));
    before.current = held;
    for (const itemId of ended) onEnd(itemId);
  });
}

interface Began {
  kind: 'none' | 'one' | 'many';
  follows: readonly Watched[];
}

/**
 * How the page has begun, for as long as somebody is on it. Whoever taps one heart after the other must not see another page
 * come under the finger with the first one, and a card with a new heart stays where it is.
 */
function useBegan(follows: readonly Watched[] | undefined): Began | undefined {
  const [began, setBegan] = useState<Began>();
  if (began !== undefined || follows === undefined) return began;
  const isOne = follows.length === 1 && follows[0]?.listing !== null;
  const first: Began = { kind: follows.length === 0 ? 'none' : isOne ? 'one' : 'many', follows };
  setBegan(first);
  return first;
}

/**
 * What people want, without what this person watches already, or new cards in its place. The page asks for both at once only
 * when it begins with them, and otherwise for one after the other.
 *
 * @param isTime what stands above has come, or does not come for now
 */
function useCards(began: Began | undefined, isTime: boolean) {
  const me = useMe();
  const wanted = useAnswer('GET /v1/cards/wanted', isTime ? {} : 'skip');
  const ids = useAnswer('GET /v1/follows/ids', me && isTime ? {} : 'skip');
  const [left, setLeft] = useState<ReadonlySet<string>>();
  if (left === undefined && ids.data !== undefined) {
    setLeft(new Set(ids.data.follows.flatMap(({ itemId }) => itemId ?? [])));
  }
  const isNew = (listing: Listing) =>
    left?.has(listing.id) !== true &&
    began?.follows.some((one) => one.listing && isSameCopy(one.listing, listing)) !== true &&
    me?.sellers.some(({ seller }) => seller.handle === listing.seller.handle) !== true;

  const isReady = isTime && (me === undefined || isSettled(ids)) && isSettled(wanted);
  const people = (wanted.data?.cards ?? []).filter(({ listing }) => isNew(listing));
  const hasPeople = people.length >= FEWEST_WANTED;
  const newest = useAnswer(
    'GET /v1/listings',
    isTime && (began?.kind === 'none' || (isReady && !hasPeople)) ? NEWEST : 'skip',
  );
  const shown: readonly Shown[] = !isReady
    ? []
    : hasPeople
      ? people
      : (newest.data?.listings ?? [])
          .filter((listing) => isNew(listing) && !listing.isOnHold)
          .map((listing) => ({ listing }))
          // The page may begin with them, and then not with a hole.
          .toSorted((a, b) => Number(b.listing.photo !== null) - Number(a.listing.photo !== null));
  return {
    shown,
    isSettled: isReady && (hasPeople || isSettled(newest)),
    // Without what people want the new cards are there, so nobody has to hear of it.
    asked: hasPeople ? [] : [newest],
    reload: hasPeople ? wanted.reload : newest.reload,
  };
}

/** One line for all that did not come, with one way to try again. What is there stays. */
function Problems({ all }: { all: readonly Asked<unknown>[] }) {
  useComeBack(all);
  const missing = all.filter(({ data, error }) => error !== null && data === undefined);
  const [first] = missing;
  if (first !== undefined) {
    const again = () => {
      for (const { reload } of missing) reload();
    };
    return <Refused by={first} {...(first.error && mayPass(first.error) && { onAgain: again })} />;
  }
  const old = all.find(({ isOld }) => isOld);
  return old ? <Old by={old} /> : null;
}

const isLost = ({ error }: Asked<unknown>) => error?.code === 'offline';

/**
 * As soon as any part has a new answer, there is a connection, and what was lost is asked for once more. Only what waits looks
 * again by itself, and the page would say "No connection" above it. In a hall the phone often does not notice that itself.
 * Once: what fails again although others come has another reason, and the page must not flicker.
 */
function useComeBack(all: readonly Asked<unknown>[]): void {
  const lastAnswer = useRef(0);
  const tried = useRef(new Set<string>());
  useEffect(() => {
    const answeredAt = Math.max(...all.map(({ loadedAt }) => loadedAt));
    const isNew = answeredAt > lastAnswer.current;
    lastAnswer.current = answeredAt;
    for (const one of all) {
      if (!isLost(one)) {
        if (one.data !== undefined) tried.current.delete(one.route);
      } else if (isNew && !tried.current.has(one.route)) {
        tried.current.add(one.route);
        one.reload();
      }
    }
  });
}

const AFTER: Partial<Record<Move['kind'], string>> = { taken: ' for somebody else' };

/** One card alone is large, and says what somebody can do. Several stand beside each other, with the market of each. */
function Watching({ isOne, ...all }: ComponentProps<typeof Favorites> & { isOne: boolean }) {
  const [follow] = all.follows;
  if (!isOne || !follow?.listing) return <Favorites {...all} />;
  const { isFirst, onBroken } = all;
  return <OneWatched follow={follow} listing={follow.listing} {...{ isFirst, onBroken }} />;
}

function OneWatched({
  follow,
  listing,
  isFirst,
  onBroken,
}: {
  follow: Watched;
  listing: Listing;
  isFirst: boolean;
  onBroken: () => void;
}) {
  const [isWanting, setWanting] = useState(false);
  const part = useWantSheet(isWanting);
  const { market } = follow;
  // Never one that is on hold for them: then something waits, and this is a row below it.
  const move = moveOf(follow);
  const others = market?.copies ?? 0;
  return (
    <One
      title="You’re watching"
      isFirst={isFirst}
      listing={listing}
      says={
        move && (
          <p className={`home-move ${move.kind}`}>
            {move.text}
            {AFTER[move.kind] ?? ' since you began to watch'}
          </p>
        )
      }
      onBroken={onBroken}
    >
      {others > 1 ? (
        <Button kind="main" href={copiesHref(listing)}>
          See {others} for sale
        </Button>
      ) : (
        <Button kind="main" href={`/items/${listing.id}`}>
          See the card
        </Button>
      )}
      {listing.card && (
        <Button kind="second" onTap={() => setWanting(true)}>
          Add price alert
        </Button>
      )}
      {listing.card && part && (
        <part.WantSheet
          card={listing.card}
          like={listing.slab ?? 'raw'}
          isOpen={isWanting}
          onClose={() => setWanting(false)}
        />
      )}
    </One>
  );
}

interface CardsProps {
  cards: readonly Shown[];
  /** Whoever watches nothing yet sees them large, each with a heart. */
  isNew: boolean;
  isFirst: boolean;
  onBroken: () => void;
}

function Cards({ cards, isNew, ...rest }: CardsProps) {
  const isStranger = useIsStranger();
  const [only] = cards;
  if (!isNew) return <Shelf cards={cards} {...rest} />;
  if (cards.length === 1 && only) {
    return (
      <One title="New card" listing={only.listing} {...rest}>
        <Button kind="main" href={`/items/${only.listing.id}`}>
          See the card
        </Button>
      </One>
    );
  }
  const below = isStranger
    ? 'Sign in to watch a card or make an offer.'
    : 'Tap a heart to follow its price.';
  return <Fresh cards={cards} below={below} {...rest} />;
}

/** Not whoever is signed in while the API does not answer. */
function useIsStranger(): boolean {
  const { state } = useWho();
  return state === 'nobody' || state === 'no_account';
}

/** One line for whoever is new: a card that they look for, or a shop of their own. */
function Invitation({ hasCards }: { hasCards: boolean }) {
  const isStranger = useIsStranger();
  const [isWanting, setWanting] = useState(false);
  const part = useWantSheet(isWanting);
  const first = useAccountFirst();
  useWish(undefined, ({ what }) => setWanting(what === 'want'));
  if (isStranger && hasCards) {
    return (
      <p className="home-line">
        Selling cards? <Link href="/sell">Open a shop, it’s free</Link>
      </p>
    );
  }
  return (
    <div className="home-line">
      <span>Looking for one card?</span>{' '}
      <Button onTap={() => first(() => setWanting(true), { what: 'want' })}>
        Tell us which one
      </Button>
      {part && <part.WantSheet isOpen={isWanting} onClose={() => setWanting(false)} />}
    </div>
  );
}
