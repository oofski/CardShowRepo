'use client';
import { Button } from '../../parts/Button.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Link } from '../../router.tsx';
import { BoothNumber, spokenBooth } from './BoothNumber.tsx';
import { useGotIt } from './got-it.ts';
import { Answer, Clock, Item, type OnOpen, Why } from './Item.tsx';
import { useLook } from './on-list.ts';
import type { Walk } from './use-walk.ts';
import { type OnList, type Stop, toGo } from './walk.ts';

interface WalkListProps {
  walk: Walk;
  stops: NonNullable<Walk['stops']>;
  /** For a show that is still to come: nothing is seen yet, and no booth is the next one. */
  isPlan?: boolean;
  onOpen: OnOpen;
}

/** The own list from booth to booth. The next one is large, and what is seen stands at the end. */
export function WalkList({ walk, stops: { open, done }, isPlan = false, onOpen }: WalkListProps) {
  const [next, ...others] = isPlan ? [undefined, ...open] : open;
  const count = open.reduce((sum, { cards }) => sum + cards.length, 0);
  const each = { walk, onOpen };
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
            <DoneStop key={stop.id} stop={stop} {...each} />
          ))}
        </ol>
      )}
    </section>
  );
}

interface StopProps {
  stop: Stop;
  walk: Walk;
  onOpen: OnOpen;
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
  const why = <Why card={card} onEnd={walk.reload} hasPrice />;
  return (
    <li className={card.ends === null ? 'show-next' : 'show-next show-runs'}>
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
        {card.kind === 'listed' && card.online ? (
          <Link className="show-online" href={look.href}>
            {why}
          </Link>
        ) : (
          why
        )}
      </div>
      <div className="show-does">
        <Answer card={card} look={look} kind="main" onOpen={onOpen} />
        <Seen stop={stop} walk={walk} />
      </div>
      <Link className="show-photo" href={look.href}>
        <span className="sr">{look.name}</span>
        <Picture src={look.large} cut={look.cut} number={look.number} onBroken={walk.reload} />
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

/** One line in grey, and what still runs there. A tap on what it says takes it back. */
function DoneStop({ stop, walk, onOpen }: StopProps) {
  const { mark, cards } = stop;
  const spoken = spokenBooth(stop.tableNumber, stop.shop);
  const { got, problems } = useGotIt(stop, (cardId) => walk.setMark(stop, 'got', cardId));
  const running = cards.filter(({ id, ends }) => ends !== null && id !== stop.got);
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
      {running.length > 0 && (
        <ul className="show-clocks">
          {running.map((card) => (
            <Clock
              key={card.id}
              card={card}
              walk={walk}
              hasName={running.length > 1}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
      {problems.map((by) => (
        <Refused key={by.route} by={by} />
      ))}
    </li>
  );
}
