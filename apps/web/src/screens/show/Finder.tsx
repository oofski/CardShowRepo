'use client';
import { type ReactNode, useEffect, useState } from 'react';

import type { Listing } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { Badge } from '../../parts/Badge.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Price } from '../../parts/Price.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName, numberOf } from '../../text/card-name.ts';
import { tableParts } from '../../text/place.ts';
import { findBooths } from '../browse/find-table.ts';
import { BoothRows } from './BoothRows.tsx';
import { Answer, type OnOpen, Why } from './Item.tsx';
import { useLook } from './on-list.ts';
import type { Walk } from './use-walk.ts';
import { type Booth, type OnList, type Stop, whatIsAt, whyText } from './walk.ts';

/** So many cards of a booth stand beside each other on a computer. A phone shows three. */
const FIRST_CARDS = 5;
/** Shops that share a number. More than that share a hall, and then the list is better. */
const MOST_EXACT = 3;
/** Whoever types 14 has typed 1 before, and nobody has to load the cards of booth 1 for that. */
const PAUSE_MS = 300;

interface FinderProps {
  text: string;
  /** All of the show. */
  asked: Asked<{ booths: Booth[] }>;
  walk: Walk;
  /** All cards at the show with these words. */
  cardsHref: string;
  onOpen: OnOpen;
}

/** What somebody types at a show. A number shows the booth itself at once, and letters the shops. */
export function Finder({ text, asked, walk, cardsHref, onOpen }: FinderProps) {
  const words = text.trim();
  const isSettled = useIsSettled(words);
  const { data, error } = asked;
  if (data === undefined) {
    return error === null ? <Loading onAgain={asked.reload} /> : <Refused by={asked} />;
  }
  if (words === '') return <Rows title="All booths" booths={data.booths} isFirst />;
  const { exact, others } = findBooths(data.booths, words);
  const isNumber = /\d/.test(words);
  const shown = exact.length > MOST_EXACT ? [] : exact;
  const rows = exact.length > MOST_EXACT ? [...exact, ...others] : others;
  const isNothing = exact.length + others.length === 0;
  const stops = [...(walk.stops?.open ?? []), ...(walk.stops?.done ?? [])];
  return (
    <>
      {shown.map((booth, index) => (
        <Found
          key={booth.id}
          booth={booth}
          stop={stops.find(({ id }) => id === booth.id)}
          isFirst={index === 0}
          mayAsk={isSettled}
          walk={walk}
          onOpen={onOpen}
        />
      ))}
      {isNothing && (
        <p className="show-nothing" role="status">
          {isNumber ? `No booth ${bare(words)} here.` : `No shop with “${words}” here.`}
        </p>
      )}
      {/* Which cards are there only the API knows, and it is asked once and not with each letter. */}
      {!isNumber && (
        <Link className="button quiet" href={cardsHref}>
          <span>Search cards for “{words}”</span>
        </Link>
      )}
      {rows.length > 0 ? (
        <Rows
          title={
            shown.length > 0
              ? `More booths with ${bare(words)}`
              : `Booths with ${isNumber ? bare(words) : `“${words}”`}`
          }
          booths={rows}
          isFirst={shown.length === 0}
        />
      ) : (
        isNothing && <Rows title="All booths" booths={data.booths} isFirst />
      )}
    </>
  );
}

/** "Booth 14" as it is typed -> 14 */
const bare = (words: string) => tableParts(words.replace(/^\w/, (one) => one.toUpperCase())).number;

/** Whether nobody has typed for a moment. */
function useIsSettled(text: string): boolean {
  const [settled, setSettled] = useState<string>();
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return settled === text;
}

const Title = ({ isFirst, children }: { isFirst: boolean; children: ReactNode }) =>
  isFirst ? <h1 tabIndex={-1}>{children}</h1> : <h2>{children}</h2>;

function Rows({
  title,
  booths,
  isFirst,
}: {
  title: string;
  booths: readonly Booth[];
  isFirst: boolean;
}) {
  return (
    <section className="show-more">
      <Title isFirst={isFirst}>{title}</Title>
      <BoothRows booths={booths} />
    </section>
  );
}

/** Who stands there, their own card first, and then a few of the others. */
function Found({
  booth: { id, tableNumber, seller, itemCount },
  stop,
  isFirst,
  mayAsk,
  walk,
  onOpen,
}: {
  booth: Booth;
  stop: Stop | undefined;
  isFirst: boolean;
  mayAsk: boolean;
  walk: Walk;
  onOpen: OnOpen;
}) {
  const query = { boothId: id, limit: FIRST_CARDS };
  const first = useAnswer('GET /v1/listings', mayAsk && itemCount > 0 ? { query } : 'skip');
  const { own, others } = whatIsAt(stop?.cards ?? [], first.data);
  // Without the own list nobody knows whether a price is the one for this person.
  const count = walk.isLoading ? 0 : own.length + others.length;
  // The list of booths is a little older than what the booth has said itself.
  const isEmpty = itemCount === 0 || first.data?.listings.length === 0;
  const total = Math.max(itemCount, first.data?.listings.length ?? 0);
  const { word, number } =
    tableNumber === null ? { word: '', number: '' } : tableParts(tableNumber);
  return (
    <section className="show-found">
      <div className="show-part">
        <Title isFirst={isFirst}>
          <Link href={`/booths/${id}`}>
            <span className="sr">
              {word} {number},{' '}
            </span>
            {seller.displayName}
          </Link>
        </Title>
        {!isEmpty && (
          <Link className="button quiet" href={`/booths/${id}`}>
            <span>
              See all {total.toLocaleString('en-US')}
              <span className="sr"> cards of {seller.displayName}</span>
            </span>
          </Link>
        )}
      </div>
      {count > 0 && (
        <ul className="show-cards">
          {own.slice(0, FIRST_CARDS).map((card, index) => (
            <OwnCard
              key={card.id}
              card={card}
              isMain={isFirst && index === 0}
              walk={walk}
              onOpen={onOpen}
            />
          ))}
          {others.slice(0, Math.max(0, FIRST_CARDS - own.length)).map((listing) => (
            <CardAt key={listing.id} listing={listing} />
          ))}
        </ul>
      )}
      {count === 0 && isEmpty && (
        <p className="muted">
          {itemCount === 0 ? 'No cards are at this booth yet.' : 'No card is left at this booth.'}
        </p>
      )}
      {count === 0 && !isEmpty && first.error === null && (
        <div className="show-cards shapes" aria-hidden="true">
          {[0, 1, 2].map((one) => (
            <div key={one} className="shape tiles" />
          ))}
        </div>
      )}
      <Refused by={first} onAgain={first.reload} />
    </section>
  );
}

/** A card of their list. Where something runs out it says what the list says, with the same button. */
function OwnCard({
  card,
  isMain,
  walk,
  onOpen,
}: {
  card: OnList;
  isMain: boolean;
  walk: Walk;
  onOpen: OnOpen;
}) {
  const look = useLook(card);
  const { kind, listing, online } = card;
  const isRunning = card.ends !== null;
  return (
    <li className={isRunning ? 'show-runs' : undefined}>
      <Link href={look.href}>
        <Picture src={look.large} cut={look.cut} number={look.number} onBroken={walk.reload} />
        <span>
          {listing && !isRunning ? (
            <Price price={listing.price} />
          ) : (
            <span className="show-cost">
              {look.price}
              {kind === 'counter' && ' for you'}
            </span>
          )}
          <b>{look.name}</b>
          <span className="muted">{look.grade}</span>
          {isRunning ? (
            <Why card={card} onEnd={walk.reload} hasPrice />
          ) : listing?.isOnHold ? (
            <OnHold />
          ) : (
            <span className="show-mine">
              {kind === 'offered' || online ? whyText(card) : 'On your list'}
            </span>
          )}
        </span>
      </Link>
      <Answer card={card} look={look} kind={isMain ? 'main' : 'second'} onOpen={onOpen} />
    </li>
  );
}

/** For somebody else. */
const OnHold = () => <Badge kind="warn">On hold</Badge>;

const CardAt = ({ listing }: { listing: Listing }) => (
  <li>
    <Link href={`/items/${listing.id}`}>
      <Picture src={listing.photo?.large} cut={listing.photo?.cut} number={numberOf(listing)} />
      <span>
        <Price price={listing.price} />
        <b>{cardName(listing).line1}</b>
        <span className="muted">{copyName(listing)}</span>
        {listing.isOnHold && <OnHold />}
      </span>
    </Link>
  </li>
);
