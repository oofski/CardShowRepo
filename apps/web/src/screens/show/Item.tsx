'use client';
import type { ReactNode } from 'react';

import { Button } from '../../parts/Button.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { Link } from '../../router.tsx';
import type { Opened } from '../deals/AnswerSheets.tsx';
import { type Look, useLook } from './on-list.ts';
import type { Walk } from './use-walk.ts';
import { type OnList, whyText } from './walk.ts';

// One card of the own list. In the walk, at a booth that somebody has found by its number, and at one that is seen it says the
// same, and its button does the same.

export type OnOpen = (open: Opened) => void;

/** What a tap on its button opens. Undefined where there is nothing to do. */
function openedBy({ kind, offer }: OnList, card: Look): Opened | undefined {
  if (offer === undefined || kind === 'offered' || kind === 'listed') return undefined;
  return { what: kind === 'hold' ? 'hold' : 'yes', offer, card };
}

/** One card of a booth. All of its line opens it, and only the button does what it says. */
export function Item({ card, walk, onOpen }: { card: OnList; walk: Walk; onOpen: OnOpen }) {
  const look = useLook(card);
  return (
    <li className="show-item">
      <Link href={look.href}>
        <Picture src={look.photo} cut={look.cut} number={look.number} onBroken={walk.reload} />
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

/** What still runs at a booth that is seen: one line, or a wrong tap on "Seen" would hide the offer that ends first. */
export function Clock({
  card,
  walk,
  hasName,
  onOpen,
}: {
  card: OnList;
  walk: Walk;
  /** Several run there. */
  hasName: boolean;
  onOpen: OnOpen;
}) {
  const look = useLook(card);
  const opened = openedBy(card, look);
  if (opened === undefined) return null;
  return (
    <li>
      <Button onTap={() => onOpen(opened)}>
        <span className={hasName ? undefined : 'sr'}>{look.name}: </span>
        <Why card={card} onEnd={walk.reload} price={look.price} />
      </Button>
    </li>
  );
}

/** What runs out, or why it is in the list. */
export function Why({
  card,
  price,
  hasPrice = false,
  onEnd,
}: {
  card: OnList;
  price?: string | undefined;
  /** What the seller asks stands above it. */
  hasPrice?: boolean;
  onEnd: () => void;
}): ReactNode {
  const { kind, ends } = card;
  const left = ends !== null && (
    <b className="keep">
      <TimeLeft until={ends} onEnd={onEnd} isPlain />
    </b>
  );
  if (kind === 'counter') {
    return (
      <span className="show-why">
        {!hasPrice && <b>{price} for you, </b>}
        {left}
      </span>
    );
  }
  if (kind === 'hold') return <span className="show-why">On hold for you, {left}</span>;
  const text = whyText(card);
  return text === undefined ? null : <span className="show-why">{text}</span>;
}

/** What somebody can do about it on the way. A yes asks first, and a hold is something to show. */
export function Answer({
  card,
  look,
  kind,
  onOpen,
}: {
  card: OnList;
  look: Look;
  kind: 'main' | 'second';
  onOpen: OnOpen;
}) {
  const opened = openedBy(card, look);
  if (opened === undefined) return null;
  return (
    <Button kind={kind} onTap={() => onOpen(opened)}>
      {opened.what === 'hold' ? 'Show the seller' : `Accept ${look.price}`}
      <span className="sr">, {look.name}</span>
    </Button>
  );
}
