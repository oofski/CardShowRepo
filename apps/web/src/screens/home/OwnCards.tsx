'use client';
import { useAnswer } from '../../api/use-answer.ts';
import type { Table } from '../../offline/copy.ts';
import { Button } from '../../parts/Button.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import { Link } from '../../router.tsx';
import { cardName, copyName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import type { Line } from '../stock/stock.ts';
import { aboutText, numberOf } from './moves.ts';
import type { Stock } from './shop-day.ts';
import { Stand } from './Stand.tsx';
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
  onPrice: (itemId: string) => void;
}

/** What the page shows while nobody waits for an answer: what this shop has for sale. */
export function OwnCards({ stock, isWhole, booth, hasBooth, onPrice }: OwnCardsProps) {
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
  if (forSale.length === 1) {
    return <OnlyCard line={only} booth={booth} hasBooth={hasBooth} onPrice={onPrice} />;
  }
  // The newest, and those with a photo first.
  const shown = forSale
    .toSorted((a, b) => Number(b.photo !== null) - Number(a.photo !== null))
    .slice(0, IN_VIEW);
  return (
    <section className="desk-wide desk-own">
      <Title
        className="desk-title"
        isFirst
        end={<Link href="/inventory">Open inventory</Link>}
        {...(!hasBooth && { below: 'Add your booth so buyers can find them.' })}
      >
        {cardsText(forSale.length, isWhole)} for sale
      </Title>
      {!hasBooth && (
        <div className="desk-acts">
          <Button kind="second" href="/seller/tables">
            Add my booth
          </Button>
        </div>
      )}
      <ul>
        {shown.map((line) => (
          <li key={line.id}>
            <Link className="home-card desk-card" href={hrefOf(line)}>
              <Stand
                className="desk-stand"
                src={line.photo}
                number={line.item && numberOf(line.item)}
              />
              <span>
                <Price price={askingPrice(line.priceCents)} />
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

/** One card alone: it is as large as it can be, and stands beside its words. */
function OnlyCard({
  line,
  booth,
  hasBooth,
  onPrice,
}: Pick<OwnCardsProps, 'booth' | 'hasBooth' | 'onPrice'> & { line: Line }) {
  const { id, item, photo, priceCents } = line;
  // Until the large photo is here the small one is.
  const whole = useAnswer(
    'GET /v1/items/{itemId}',
    photo === null ? 'skip' : { path: { itemId: id } },
  ).data;
  const large = whole?.photos.find(({ kind }) => kind === 'front')?.links?.large;
  const spoken = item === undefined ? nameOf(line) : cardName(item).spoken;
  const isHere = booth?.show.isOn === true && booth.tableNumber !== null;
  const changePrice = (
    <Button kind={hasBooth ? 'second' : 'quiet'} onTap={() => onPrice(id)}>
      Change my price
    </Button>
  );
  return (
    <section className="desk-wide desk-only home-one">
      <Title className="desk-title" isFirst>
        1 card for sale
      </Title>
      <Link className="home-card desk-card" href={hrefOf(line)}>
        <span className="sr">{spoken}</span>
        <Stand className="desk-stand" src={large ?? photo} number={item && numberOf(item)} />
      </Link>
      <div>
        <p className="home-one-name">{nameOf(line)}</p>
        <p className="muted">{item && aboutText(item)}</p>
        <Price price={askingPrice(priceCents)} isLarge />
        {!hasBooth && <p className="muted">Add your booth so buyers can find it.</p>}
        {isHere && <p className="muted">Buyers find it at {tableText(booth.tableNumber ?? '')}.</p>}
        <div className="desk-acts">
          {!hasBooth && (
            <Button kind="second" href="/seller/tables">
              Add my booth
            </Button>
          )}
          {changePrice}
        </div>
      </div>
    </section>
  );
}

const WAYS = [
  { href: '/sell/photo', name: 'Take a picture', hint: 'Any card, graded or not' },
  { href: '/sell/scan', name: 'Scan a slab', hint: 'For graded cards' },
  { href: '/sell/import', name: 'Add a list', hint: 'Faster for many cards' },
];

/** How more cards come in. `isFirst`: there is none yet, so the page is about nothing else. */
export function AddMore({ isFirst = false }: { isFirst?: boolean }) {
  return (
    <section className="desk-wide desk-more">
      <Title className="desk-title" isFirst={isFirst}>
        {isFirst ? 'Add your first card' : 'Add more cards'}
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
