'use client';
import { type ReactNode, useState } from 'react';

import { Button } from '../../parts/Button.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { Link } from '../../router.tsx';
import { AnswerSheets, type Opened } from '../deals/AnswerSheets.tsx';
import { Stand } from '../home/Stand.tsx';
import { BoothNumber, spokenBooth } from './BoothNumber.tsx';
import { useGotIt } from './got-it.ts';
import { type Look, useLook } from './on-list.ts';
import type { Walk } from './use-walk.ts';
import { type OnList, type Stop, toGo, whyText } from './walk.ts';

interface WalkListProps {
  walk: Walk;
  stops: NonNullable<Walk['stops']>;
  /** For a show that is still to come: nothing is seen yet, and no booth is the next one. */
  isPlan?: boolean;
}

/** The own list from booth to booth. The next one is large, and what is seen stands at the end. */
export function WalkList({ walk, stops: { open, done }, isPlan = false }: WalkListProps) {
  const [opened, setOpened] = useState<Opened>();
  const [next, ...others] = isPlan ? [undefined, ...open] : open;
  const count = open.reduce((sum, { cards }) => sum + cards.length, 0);
  const each = { walk, onOpen: setOpened };
  return (
    <section className={isPlan ? 'show-walk plan' : 'show-walk'} aria-labelledby="walk">
      <div className="show-part">
        <h2 id="walk">{isPlan ? 'From your list' : 'Your list'}</h2>
        <p className="muted" role={isPlan ? undefined : 'status'}>
          {isPlan ? `${count} ${count === 1 ? 'card' : 'cards'}` : toGo(open.length, done.length)}
        </p>
      </div>
      {next && (
        <ol className="show-now">
          <NextStop key={next.id} stop={next} {...each} />
        </ol>
      )}
      {(others.length > 0 || done.length > 0) && (
        <ol className="show-then" start={next ? 2 : 1}>
          {others.map(
            (stop) => stop && <OneStop key={stop.id} stop={stop} isPlan={isPlan} {...each} />,
          )}
          {done.map((stop) => (
            <DoneStop key={stop.id} stop={stop} walk={walk} />
          ))}
        </ol>
      )}
      <AnswerSheets open={opened} offers={walk.offers} onOpen={setOpened} onEnd={walk.reload} />
    </section>
  );
}

interface StopProps {
  stop: Stop;
  walk: Walk;
  onOpen: (open: Opened) => void;
}

function Seen({ stop, walk }: Pick<StopProps, 'stop' | 'walk'>) {
  return (
    <button
      type="button"
      className="button second"
      aria-pressed={false}
      onClick={() => walk.setMark(stop, 'seen')}
    >
      Seen<span className="sr">, {spokenBooth(stop.tableNumber, stop.shop)}</span>
    </button>
  );
}

/** What runs out first, or the next number: large, with its card and the one button of the page that is solid. */
function NextStop({ stop, walk, onOpen }: StopProps) {
  const [first, ...others] = stop.cards;
  if (first === undefined) return null;
  return <Large stop={stop} card={first} others={others} walk={walk} onOpen={onOpen} />;
}

function Large({
  stop,
  card,
  others,
  walk,
  onOpen,
}: StopProps & { card: OnList; others: readonly OnList[] }) {
  const look = useLook(card);
  const { id, tableNumber, shop } = stop;
  return (
    <li className="show-next">
      <div className="show-about">
        <Link className="show-place" href={`/booths/${id}`}>
          <BoothNumber tableNumber={tableNumber} />
          <span className="show-shop">
            {shop}
            {tableNumber === null && <span className="muted">Booth not known yet</span>}
          </span>
        </Link>
        <h3>
          {look.name}
          {look.grade !== '' && (
            <>
              , <span className="keep">{look.grade}</span>
            </>
          )}
        </h3>
        {look.price !== undefined && (
          <p className="show-cost">
            {look.price}
            {card.kind === 'counter' && ' for you'}
          </p>
        )}
        <Why card={card} onEnd={walk.reload} isLarge />
        <div className="show-does">
          <Answer card={card} look={look} kind="main" onOpen={onOpen} />
          <Seen stop={stop} walk={walk} />
        </div>
      </div>
      <Link className="show-photo" href={look.href}>
        <span className="sr">{look.name}</span>
        <Stand src={look.large} number={look.number} onBroken={walk.reload} />
      </Link>
      {others.length > 0 && (
        <ul className="show-items">
          {others.map((one) => (
            <Item key={one.id} card={one} walk={walk} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </li>
  );
}

function OneStop({ stop, walk, isPlan, onOpen }: StopProps & { isPlan: boolean }) {
  return (
    <li className="show-stop">
      <StopHead stop={stop} />
      {!isPlan && <Seen stop={stop} walk={walk} />}
      <ul className="show-items">
        {stop.cards.map((card) => (
          <Item key={card.id} card={card} walk={walk} onOpen={onOpen} />
        ))}
      </ul>
    </li>
  );
}

const StopHead = ({ stop: { id, tableNumber, shop } }: { stop: Stop }) => (
  <Link className="show-booth" href={`/booths/${id}`}>
    <BoothNumber tableNumber={tableNumber} />
    <span className="show-shop">
      <b>{shop}</b>
      {tableNumber === null && <span className="muted">Booth not known yet</span>}
    </span>
  </Link>
);

/** One line in grey. A tap on what it says takes it back. */
function DoneStop({ stop, walk }: Pick<StopProps, 'stop' | 'walk'>) {
  const { mark } = stop;
  const spoken = spokenBooth(stop.tableNumber, stop.shop);
  const { got, problems } = useGotIt(stop, () => walk.setMark(stop, 'got'));
  return (
    <li className="show-stop done">
      <StopHead stop={stop} />
      <div className="show-ticks">
        <button
          type="button"
          className="show-mark"
          aria-pressed
          onClick={() => walk.setMark(stop, mark === 'got' ? 'seen' : undefined)}
        >
          <Icon name="check" />
          {mark === 'got' ? 'Got it' : 'Seen'}
          <span className="sr">, {spoken}</span>
        </button>
        {mark === 'seen' && (
          <Button onTap={got}>
            Got it<span className="sr">, {spoken}</span>
          </Button>
        )}
      </div>
      {problems.map((by) => (
        <Refused key={by.route} by={by} />
      ))}
    </li>
  );
}

/** One card of a booth. All of its line opens it, and only the button does what it says. */
function Item({ card, walk, onOpen }: { card: OnList; walk: Walk; onOpen: StopProps['onOpen'] }) {
  const look = useLook(card);
  return (
    <li className="show-item">
      <Link href={look.href}>
        <Stand src={look.photo} number={look.number} onBroken={walk.reload} />
        <span className="show-words">
          <b>{look.name}</b>
          {look.grade !== '' && <span className="muted">{look.grade}</span>}
          <Why card={card} onEnd={walk.reload} price={look.price} />
        </span>
        {look.price !== undefined && <span className="show-cost">{look.price}</span>}
      </Link>
      <Answer card={card} look={look} kind="second" onOpen={onOpen} />
    </li>
  );
}

/** What runs out, or why it is in the list. */
function Why({
  card,
  price,
  isLarge = false,
  onEnd,
}: {
  card: OnList;
  price?: string | undefined;
  isLarge?: boolean;
  onEnd: () => void;
}): ReactNode {
  const { kind, ends } = card;
  const left = ends !== null && (
    <b className="keep">
      <TimeLeft until={ends} onEnd={onEnd} />
    </b>
  );
  if (kind === 'counter') {
    return (
      <span className="show-why">
        {!isLarge && <b>{price} for you, </b>}
        {left}
      </span>
    );
  }
  if (kind === 'hold') return <span className="show-why">On hold for you, {left}</span>;
  const text = whyText(card);
  return text === undefined ? null : <span className="show-why">{text}</span>;
}

/** What somebody can do about it on the way. A yes asks first, and a hold is something to show. */
function Answer({
  card: { kind, offer },
  look,
  kind: weight,
  onOpen,
}: {
  card: OnList;
  look: Look;
  kind: 'main' | 'second';
  onOpen: StopProps['onOpen'];
}) {
  if (offer === undefined || kind === 'offered' || kind === 'listed') return null;
  const isHold = kind === 'hold';
  return (
    <Button
      kind={weight}
      onTap={() => onOpen({ what: isHold ? 'hold' : 'yes', offer, card: look })}
    >
      {isHold ? 'Show the seller' : `Accept ${look.price}`}
      <span className="sr">, {look.name}</span>
    </Button>
  );
}
