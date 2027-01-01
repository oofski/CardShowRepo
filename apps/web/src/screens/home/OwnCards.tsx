'use client';
import { useAnswer } from '../../api/use-answer.ts';
import type { Hold, Table } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName, numberOf } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import type { Line } from '../stock/stock.ts';
import { aboutText } from './moves.ts';
import type { Stock } from './shop-day.ts';
import { Title } from './Title.tsx';

/** As many as stand beside each other. */
const IN_VIEW = 3;
const countOf = (count: number, isWhole: boolean) =>
  `${count.toLocaleString('en-US')}${isWhole ? '' : '+'}`;
const cardsText = (count: number, isWhole = true) =>
  `${countOf(count, isWhole)} ${count === 1 ? 'card' : 'cards'}`;

interface OwnCardsProps {
  stock: Stock;
  /** The phone has all of them. Otherwise it is a number with a plus. */
  isWhole: boolean;
  booth: Table | undefined;
  hasBooth: boolean;
  /** Who has it on hold. null = nobody knows who. */
  holdOf: (line: Line) => Hold | null | undefined;
  /** A hold has ended. */
  onEnd: () => void;
  onPrice: (itemId: string) => void;
}

/** What the page shows while nobody waits for an answer: what this shop has for sale. */
export function OwnCards({ stock, isWhole, holdOf, ...about }: OwnCardsProps) {
  const { forSale, hidden } = stock;
  const [only] = forSale;
  if (only === undefined) {
    return (
      <section className="desk-wide desk-none">
        <Title className="desk-title" isFirst>
          No cards for sale
        </Title>
        <p className="muted">
          {hidden === 1
            ? 'You have 1 card that buyers cannot buy yet.'
            : `You have ${countOf(hidden, isWhole)} cards that buyers cannot buy yet.`}
        </p>
        <Button kind="second" href="/inventory">
          Open inventory
        </Button>
      </section>
    );
  }
  if (forSale.length === 1) return <OnlyCard line={only} hold={holdOf(only)} {...about} />;
  const isHeld = (line: Line) => holdOf(line) !== undefined;
  // The newest, and those with a photo first.
  const shown = forSale
    .toSorted((a, b) => Number(b.photo !== null) - Number(a.photo !== null))
    .slice(0, IN_VIEW);
  return (
    <section className="desk-wide desk-own">
      <Title className="desk-title" isFirst end={<Link href="/inventory">Open inventory</Link>}>
        {cardsText(forSale.length, isWhole)} {forSale.every(isHeld) ? 'on hold' : 'for sale'}
      </Title>
      {!about.hasBooth && (
        <div className="desk-acts">
          <p className="muted">Add your booth so buyers can find them.</p>
          <Button kind="second" href="/seller/tables">
            Add my booth
          </Button>
        </div>
      )}
      <ul>
        {shown.map((line) => (
          <li key={line.id}>
            <Link className="home-card desk-card" href={hrefOf(line)}>
              <Picture
                className="desk-stand"
                src={line.photo}
                cut={line.cut}
                number={line.item && numberOf(line.item)}
              />
              <span>
                {isHeld(line) ? (
                  <p className="price">On hold</p>
                ) : (
                  <Price price={askingPrice(line.priceCents)} />
                )}
                <b className="home-name">{nameOf(line)}</b>
                <span className="muted">{line.item && copyName(line.item)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

const hrefOf = ({ ref, id }: Line) => ('itemId' in ref ? `/inventory/${id}` : '/waiting');
const nameOf = ({ name }: Line) => (typeof name === 'string' ? name : cardName(name).line1);

/**
 * One card alone: it is as large as it can be, and stands beside its words. On hold it is not to be had, so the page says for
 * whom it is and how long, and leads there.
 */
function OnlyCard({
  line,
  hold,
  booth,
  hasBooth,
  onEnd,
  onPrice,
}: Pick<OwnCardsProps, 'booth' | 'hasBooth' | 'onEnd' | 'onPrice'> & {
  line: Line;
  hold: Hold | null | undefined;
}) {
  const { id, item, photo, cut, priceCents } = line;
  // Until the large photo is here the small one is.
  const whole = useAnswer(
    'GET /v1/items/{itemId}',
    photo === null ? 'skip' : { path: { itemId: id } },
  ).data;
  const front = whole?.photos.find(({ kind }) => kind === 'front');
  const large = front?.links?.large;
  const spoken = item === undefined ? nameOf(line) : cardName(item).spoken;
  const isHere = booth?.show.isOn === true && booth.tableNumber !== null;
  const isHeld = hold !== undefined;
  const until = hold?.hold?.expiresAt;
  const whom = hold ? (
    <>
      For {hold.other.displayName} at {money(hold.amountCents)}
      {until && (
        <>
          , <TimeLeft until={until} onEnd={onEnd} />
        </>
      )}
    </>
  ) : (
    'Somebody has it on hold.'
  );
  return (
    <section className="desk-wide desk-only home-one">
      <Title className="desk-title" isFirst {...(isHeld && { below: whom })}>
        1 card {isHeld ? 'on hold' : 'for sale'}
      </Title>
      <Link className="home-card desk-card" href={hrefOf(line)}>
        <span className="sr">{spoken}</span>
        <Picture
          className="desk-stand"
          src={large ?? photo}
          cut={large ? front?.cut : cut}
          number={item && numberOf(item)}
          isNumberSaid
        />
      </Link>
      <div>
        <p className="home-one-name">{nameOf(line)}</p>
        <p className="muted">{item && aboutText(item)}</p>
        <Price price={askingPrice(hold ? hold.amountCents : priceCents)} isLarge />
        {isHeld ? (
          <div className="desk-acts">
            <Button kind="second" href={hold ? `/deals/offers/${hold.id}` : hrefOf(line)}>
              {hold ? 'Open the offer' : 'Open my card'}
            </Button>
          </div>
        ) : (
          <>
            {!hasBooth && <p className="muted">Add your booth so buyers can find it.</p>}
            {isHere && (
              <p className="muted">Buyers find it at {tableText(booth.tableNumber ?? '')}.</p>
            )}
            <div className="desk-acts">
              {!hasBooth && (
                <Button kind="second" href="/seller/tables">
                  Add my booth
                </Button>
              )}
              <Button kind={hasBooth ? 'second' : 'quiet'} onTap={() => onPrice(id)}>
                Change my price
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

const WAYS = [
  { href: '/sell/photo', name: 'Take a picture', hint: 'Any card, graded or not' },
  { href: '/sell/scan', name: 'Scan a slab', hint: 'For graded cards' },
  { href: '/sell/import', name: 'Add a list', hint: 'Faster for many cards' },
];

/** Why the shop has no card: it is new, it has sold the last one lately, or nobody knows. */
export type Bare = 'new' | 'sold' | 'empty';

/** How more cards come in. `bare`: there is none, so the page begins with it. */
export function AddMore({ bare }: { bare?: Bare }) {
  return (
    <section className="desk-wide desk-more">
      <Title
        className="desk-title"
        isFirst={bare !== undefined}
        {...(bare === 'sold' && { below: 'Add more cards to keep selling.' })}
      >
        {bare === 'new' ? 'Add your first card' : bare === 'sold' ? 'All sold' : 'Add more cards'}
      </Title>
      <ul>
        {WAYS.map(({ href, name, hint }) => (
          <li key={href}>
            <Button href={href}>{name}</Button> <span className="muted desk-hint">{hint}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What is in stock, in numbers. What everybody asks is public, and what the cards have cost never stands here. */
export function StockFacts({
  stock: { forSale, askCents, withoutPrice },
  isWhole,
  hasCount,
}: {
  stock: Stock;
  isWhole: boolean;
  hasCount: boolean;
}) {
  return (
    <section className="desk-stock" aria-label="Your cards">
      <dl>
        {hasCount && (
          <div>
            <dt>Cards for sale</dt>
            <dd>{countOf(forSale.length, isWhole)}</dd>
          </div>
        )}
        {askCents > 0 && (
          <div>
            <dt>Total asking price</dt>
            <dd>
              {money(askCents)}
              {isWhole ? '' : '+'}
            </dd>
          </div>
        )}
        {withoutPrice > 0 && (
          <div>
            <dt>Without a price</dt>
            <dd>{countOf(withoutPrice, isWhole)}</dd>
          </div>
        )}
      </dl>
      {hasCount && <Button href="/inventory">Open inventory</Button>}
    </section>
  );
}
