'use client';
import { compsWords, SOLD_SITES } from '@app/domain';
import { type ReactNode, useId, useState } from 'react';

import type { BidForSeller } from '../../api/schema.ts';
import { Button } from '../../parts/Button.tsx';
import { Icon } from '../../parts/icons.tsx';
import { toast } from '../../parts/toast.tsx';
import { Link } from '../../router.tsx';
import { run } from '../../run.ts';
import { money, priceText } from '../../text/money.ts';
import { copyProblem } from '../../text/states.ts';
import { type Ask, type Group, type Market, shortList, type Slab } from './rules.ts';

/** So many rows at first. */
const ROWS = 5;

interface RowProps {
  who: string;
  more?: string | undefined;
  price: string;
  isMine?: boolean;
  isBid?: boolean;
  /** What a tap anywhere in the row does. Without it the row only says something. */
  act?: { word: string; spoken: string; href?: string; onTap?: () => unknown } | undefined;
}

/** Who, how much, and what one can do at the end. The own row is the same one in blue. */
function Row({ who, more, price, isMine = false, isBid = false, act }: RowProps) {
  const about = act && { className: 'market-act', 'aria-label': act.spoken };
  return (
    <li className={isMine ? 'market-row mine' : 'market-row'}>
      <span className="market-who">
        <b>{who}</b>
        {more && <small>{more}</small>}
      </span>
      <b className={isBid ? 'market-price up' : 'market-price'}>{price}</b>
      {act?.href !== undefined && (
        <Link href={act.href} {...about}>
          {act.word}
        </Link>
      )}
      {act?.onTap && (
        <button type="button" {...about} onClick={() => run(async () => await act.onTap?.())}>
          {act.word}
        </button>
      )}
    </li>
  );
}

function Book({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={className} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

interface SellToProps {
  /** Of the page, for whoever has none to sell. */
  group: Group | undefined;
  /** For the own copies, with a way to say yes. */
  bids: readonly BidForSeller[] | undefined;
  bidCount: number;
  onSell: (bid: BidForSeller) => unknown;
}

const nameOf = (bidder: BidForSeller['bidder']) => bidder?.displayName ?? 'Anonymous';

/** Who would buy one, the highest bid first. Only while people can pay online. */
export function SellTo({ group, bids, bidCount, onSell }: SellToProps) {
  const known = bids && bids.length > 0 ? bids : undefined;
  const others = group?.bids.highest.slice(0, ROWS) ?? [];
  const count = known ? bidCount : (group?.bids.count ?? 0);
  if (known === undefined && others.length === 0) return null;
  const lower = count - (known ?? others).length;
  return (
    <Book title="Sell to">
      <ul className="market-rows">
        {known?.map((bid) => {
          const amount = money(bid.amountCents);
          const free = bid.items.some(({ refusal }) => refusal === null);
          const [copy] = bid.items;
          const spoken = `Sell to ${nameOf(bid.bidder)} for ${amount}`;
          return (
            <Row
              key={bid.id}
              who={nameOf(bid.bidder)}
              more={free || !copy?.refusal ? undefined : copyProblem(copy.refusal)}
              price={amount}
              isBid
              act={
                free
                  ? { word: 'Sell', spoken, onTap: () => onSell(bid) }
                  : copy && {
                      word: 'Open mine',
                      spoken: 'Open my card',
                      href: `/inventory/${copy.id}`,
                    }
              }
            />
          );
        })}
        {!known &&
          others.map(({ amountCents, bidder }, index) => (
            // Nothing tells two people without a name apart.
            <Row key={index} who={nameOf(bidder)} price={money(amountCents)} isBid />
          ))}
      </ul>
      {lower > 0 && (
        <p className="market-rest">
          {lower} lower {lower === 1 ? 'bid' : 'bids'}
        </p>
      )}
    </Book>
  );
}

interface BuyFromProps {
  asks: readonly Ask[];
  /** Nobody else has one. */
  isOnlyMine: boolean;
  /** There are more than the page has loaded. */
  isMore: boolean;
  onMessage: (itemId: string) => void;
  onPrice: (itemIds: readonly string[]) => unknown;
  /** Where somebody sees what holds these own ones. Their price cannot be changed until it is over. */
  holdOf: (itemIds: readonly string[]) => string;
}

/** Who has one, the cheapest first, and the own one among them. */
export function BuyFrom(props: BuyFromProps) {
  const { asks, isOnlyMine, isMore, onMessage, onPrice, holdOf } = props;
  const [isAll, setAll] = useState(false);
  const shown = isAll ? asks : shortList(asks, ROWS);
  return (
    <Book title={isOnlyMine ? 'Yours' : 'Buy from'}>
      <ul className="market-rows">
        {shown.map(({ key, who, more, price, isMine, isOnHold, isOnline, ids }) => {
          const [id = ''] = ids;
          const text = priceText(price);
          // Below "Yours" nobody has to read "You" in each row. The place is what tells one from the next.
          const names = isOnlyMine && who === 'You' && more ? { who: more } : { who, more };
          const act = isMine
            ? isOnHold
              ? { word: 'Open', spoken: `Open what is on hold, ${text}`, href: holdOf(ids) }
              : { word: 'Change', spoken: `Change my price, ${text}`, onTap: () => onPrice(ids) }
            : isOnline
              ? { word: 'Buy', spoken: `Buy from ${who} for ${text}`, href: `/items/${id}` }
              : { word: 'Message', spoken: `Message ${who}, ${text}`, onTap: () => onMessage(id) };
          return <Row key={key} {...names} price={text} isMine={isMine} act={act} />;
        })}
      </ul>
      {shown.length < asks.length && (
        <Button onTap={() => setAll(true)}>
          See all {asks.length}
          {isMore && '+'}
          <span className="sr"> sellers</span>
        </Button>
      )}
    </Book>
  );
}

/**
 * What it went for on other sites. We only link there. eBay does not allow its name as the link, so it stands beside it
 * (routes/market.ts). Where a link cannot search, the words are on their way with a tap.
 */
export function Elsewhere({
  card,
  slab,
  payments,
  isSoldHere,
}: {
  card: NonNullable<Market['card']>;
  slab: Slab;
  payments: boolean;
  /** The page has a chart of its own. */
  isSoldHere: boolean;
}) {
  const words = compsWords({ card, slab });
  const copy = () =>
    run(async () => {
      await navigator.clipboard.writeText(words);
      toast('The name of the card is copied. Paste it there.');
    });
  return (
    <Book title={isSoldHere ? 'On other sites' : 'Sold prices'} className="market-elsewhere">
      {/* While nobody can pay here, nothing says that nobody has. */}
      <p className="market-lead">
        {payments && !isSoldHere && 'Not sold here yet. '}See what it went for on
      </p>
      <ul className="market-rows">
        {SOLD_SITES.map(({ id, name, linkFor }) => {
          const { url, hasSearch } = linkFor(words);
          return (
            <li key={id} className="market-row">
              <span className="market-who">
                <b>{name}</b>
                {!hasSearch && <small>We copy the name for you.</small>}
              </span>
              <a
                className="market-act"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Look up sold prices, ${name}`}
                {...(!hasSearch && { onClick: copy })}
              >
                Look up
                <Icon name="out" />
              </a>
            </li>
          );
        })}
      </ul>
    </Book>
  );
}
