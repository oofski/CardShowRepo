'use client';
import { type ReactNode, useState } from 'react';

import { now } from '../../api/clock.ts';
import type { Listing, Offer, Waiting } from '../../api/schema.ts';
import { type Asked, useAnswer } from '../../api/use-answer.ts';
import { later } from '../../later.ts';
import { Button } from '../../parts/Button.tsx';
import { fromWidth } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { usePayments } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { tableText } from '../../text/place.ts';
import { amountText, offerState, saleState, totalOf } from '../../text/states.ts';
import { useAnswers, useHandOver } from '../deals/answers.ts';
import type { CardLook } from '../deals/CardLine.tsx';
import { aboutText, numberOf } from './moves.ts';
import { Stand } from './Stand.tsx';
import { Title } from './Title.tsx';
import { usePresentShow } from './present-show.ts';
import { showNameOf } from './show-now.ts';
import { listWaits, numberIn, restText, shortTitle, type Wait } from './waits.ts';

const useSheets = later(() => import('../deals/answer-parts.ts'));
/** Only for an offer online. It has the form for a payment card. */
const useBuySheet = later(() => import('../deals/AcceptSheet.tsx'));

/** From here on there are three columns, as in home.css. */
export const useHasColumns = fromWidth('80rem');
/** Only then a conversation has room for the name of the shop as well. */
const useIsWidest = fromWidth('87.5rem');
/** What ends first. All of it stands in Deals, so that the favorites are in the first view too. */
const IN_VIEW = { phone: 3, computer: 5 };
/** So many of the own offers fit into their line. */
const OWN_IN_VIEW = 3;

/** The name of a card does not change, so one answer about it is good for a while. */
const NAME_MS = 5 * 60_000;

interface WaitsProps {
  by: Asked<Waiting>;
  data: Waiting;
  /** The cards that this page has loaded already, by their id. Undefined until it has. */
  known: ReadonlyMap<string, Listing> | undefined;
}

/** What waits for this person: what ends first with its card, the others as one line each, and below them their own offers. */
export function Waits({ by, data, known }: WaitsProps) {
  const payments = usePayments();
  const hasColumns = useHasColumns();
  const [open, setOpen] = useState<{ what: Sheet; offer: Offer; card: CardLook }>();
  const sheets = useSheets(open !== undefined);
  const buy = useBuySheet(open?.what === 'buy');
  const waits = listWaits(data, now(), payments).slice(
    0,
    hasColumns ? IN_VIEW.computer : IN_VIEW.phone,
  );
  const [first, ...others] = waits;
  const close = () => setOpen(undefined);
  const at = (what: Sheet) => (open?.what === what ? open.offer : undefined);
  /** As it is by now. One that is not in the list any more has ended, or the other side has answered it. */
  const latest = data.offers.find(({ id }) => id === open?.offer.id);
  const isOver = latest === undefined || !latest.isYourTurn;
  const current = open && (latest ?? { ...open.offer, isYourTurn: false });
  const line = { known, onEnd: by.reload, onOpen: setOpen };
  return (
    <>
      {first && (
        <section className="home-waits">
          <Title isFirst end={<Link href="/deals">All deals</Link>}>
            {data.count} waiting for you
          </Title>
          <ol>
            <First key={first.id} wait={first} {...line} />
            {others.map((wait) => (
              <Line key={wait.id} wait={wait} {...line} />
            ))}
          </ol>
        </section>
      )}
      <OwnOffers data={data} more={data.count - waits.length} known={known} />
      {data.inShop > 0 && (
        <Link className="home-own" href="/deals">
          <span>{data.inShop} waiting in your shop</span>
          <Icon name="forward" />
        </Link>
      )}
      {open && sheets && (
        <>
          <sheets.YesSheet
            offer={at('yes')}
            isOver={isOver}
            card={open.card}
            onCounter={() => setOpen({ ...open, what: 'counter' })}
            onClose={close}
          />
          <sheets.HoldSheet
            offer={open.what === 'hold' ? current : undefined}
            isOver={latest?.hold?.isActive !== true}
            card={open.card}
            onEnd={by.reload}
            onClose={close}
          />
          {current && (
            <sheets.CounterSheet
              offer={current}
              priceCents={current.askingPriceCents}
              isOpen={open.what === 'counter'}
              onClose={close}
            />
          )}
        </>
      )}
      {buy && current && (
        <buy.AcceptSheet offer={current} isOpen={open?.what === 'buy'} onClose={close} />
      )}
    </>
  );
}

type Sheet = 'yes' | 'counter' | 'buy' | 'hold';

interface LineProps {
  wait: Wait;
  known: WaitsProps['known'];
  onEnd: () => void;
  onOpen: (open: { what: Sheet; offer: Offer; card: CardLook }) => void;
}

/** Large: when it ends, which card, one sentence, and the one button of the page that is solid. */
function First({ wait, known, onEnd, onOpen }: LineProps) {
  const card = useLook(wait, known);
  const said = useSaid(wait, onEnd);
  return (
    <li className="home-first">
      <Link className="home-card" href={hrefOf(wait)}>
        <span className="sr">{card.name}</span>
        <Stand src={card.photo} number={card.number} />
      </Link>
      <div>
        <p className="home-left">{said.left}</p>
        <Name card={card} />
        <p className="muted">{said.whole}</p>
        <Answer wait={wait} card={card} isMain onOpen={onOpen} />
      </div>
    </li>
  );
}

/** The whole line opens what it is about. Only the button does what it says. */
function Line({ wait, known, onEnd, onOpen }: LineProps) {
  const card = useLook(wait, known);
  const said = useSaid(wait, onEnd);
  const hasColumns = useHasColumns();
  return (
    <li className="home-wait">
      <Link className="home-card" href={hrefOf(wait)}>
        <Stand src={card.photo} number={card.number} />
        <span>
          <Name card={card} />
          <span className={wait.kind === 'message' ? 'muted one-line' : 'muted'}>
            {hasColumns ? said.line : said.short}
          </span>
        </span>
      </Link>
      {hasColumns && <p className="home-when">{said.left}</p>}
      <Answer wait={wait} card={card} onOpen={onOpen} />
    </li>
  );
}

const Name = ({ card: { name, isGuess } }: { card: Look }) => (
  <b className={isGuess ? 'home-name guess' : 'home-name'}>{name}</b>
);

function hrefOf(wait: Wait): string {
  if (wait.kind === 'message') return `/deals/messages/${wait.id}`;
  if (wait.kind === 'send_back') return `/deals/sales/${wait.id}`;
  if (wait.kind === 'pay') return `/deals/sales/${wait.offer.sale?.id}`;
  return `/deals/offers/${wait.id}`;
}

interface Look extends CardLook {
  /** Only the text of the API is there, and the name in parts is still on its way. */
  isGuess: boolean;
}

/** What a card is called. An offer and a conversation have only one text for it, and a conversation has no photo. */
function useLook(wait: Wait, known: WaitsProps['known']): Look {
  const about =
    wait.kind === 'message'
      ? { ...wait.thread, title: wait.thread.about, photo: null }
      : wait.kind === 'send_back'
        ? {
            you: 'buyer' as const,
            itemId: null,
            title: wait.sale.item.title ?? 'A card',
            photo: wait.sale.item.photo,
          }
        : wait.offer;
  return useCard(about, known);
}

interface About {
  you: 'buyer' | 'seller';
  itemId: string | null;
  title: string;
  photo: string | null;
}

function useCard({ you, itemId, title, photo }: About, known: WaitsProps['known']): Look {
  const listed = itemId === null ? undefined : known?.get(itemId);
  const mayAsk = itemId !== null && known !== undefined && listed === undefined;
  const path = { itemId: itemId ?? '' };
  const isOwn = you === 'seller';
  const listing = useAnswer('GET /v1/listings/{itemId}', mayAsk && !isOwn ? { path } : 'skip', {
    goodFor: NAME_MS,
  });
  const item = useAnswer('GET /v1/items/{itemId}', mayAsk && isOwn ? { path } : 'skip', {
    goodFor: NAME_MS,
  });
  const found = listed ?? listing.data ?? item.data;
  const isGuess = mayAsk && found === undefined && (isOwn ? item : listing).error === null;
  if (found === undefined) {
    return { name: shortTitle(title), photo, number: numberIn(title), isGuess };
  }
  const thumbnail = 'photo' in found ? found.photo?.thumbnail : undefined;
  return {
    name: cardName(found).line1,
    about: aboutText(found),
    photo: photo ?? thumbnail ?? null,
    number: numberOf(found),
    isGuess: false,
  };
}

interface Said {
  /** 6 min left, or 2 new. */
  left: ReactNode;
  /** Beside the large card: all of it. */
  whole: ReactNode;
  /** In a line of a computer, where the time has a place of its own. */
  line: ReactNode;
  /** In a line of a phone. */
  short: ReactNode;
}

/** What the lines say. The words for a deal that needs a page of its own are those of that page. */
function useSaid(wait: Wait, onEnd: () => void): Said {
  const isWidest = useIsWidest();
  const offered = useOffered(wait.kind === 'counter' ? wait.offer.id : undefined);
  const here = usePresentShow();
  const left = wait.ends !== null && <TimeLeft until={wait.ends} onEnd={onEnd} />;
  const same = (text: string): Said => ({ left, whole: text, line: text, short: text });
  if (wait.kind === 'message') {
    const { unread, other, lastMessage } = wait.thread;
    const words = `“${lastMessage?.body ?? ''}”`;
    const line = isWidest ? `${other.displayName}: ${words}` : words;
    return { ...same(words), left: `${unread} new`, line };
  }
  if (wait.kind === 'send_back') return same(saleState(wait.sale, now()).text);
  const { offer } = wait;
  if (wait.kind === 'pay') return same(offerState(offer, now()).text);

  const { displayName } = offer.other;
  const amount = money(offer.amountCents);
  const withTime = (text: string) => (
    <>
      {text}
      {left && <>, {left}</>}
    </>
  );
  if (wait.kind === 'hold') {
    const { booth } = offer;
    const number = booth?.tableNumber ? tableText(booth.tableNumber) : displayName;
    const place = [number, booth && showNameOf(booth, here)].filter(Boolean).join(', ');
    const text = `On hold at ${place}`;
    return { left, whole: text, line: text, short: withTime(place) };
  }
  if (wait.kind === 'shown') {
    const text = `${displayName} holds it for you, ${amount}`;
    return { left, whole: text, line: text, short: withTime(displayName) };
  }
  if (wait.kind === 'offer') {
    const text = `${displayName} offers ${amount}`;
    return { left, whole: text, line: text, short: withTime(displayName) };
  }
  if (wait.kind === 'done') {
    const text = `Sold to ${displayName}, ${amount}`;
    return { left, whole: text, line: text, short: `${displayName}, ${amount}` };
  }
  // Nobody reads a word about shipping while nobody can pay online.
  const asks = `${displayName} asks ${wait.kind === 'stuck' ? amount : amountText(offer)}`;
  if (offered === undefined) {
    return { left, whole: asks, line: asks, short: withTime(displayName) };
  }
  const own = `you offered ${money(offered)}`;
  return {
    left,
    whole: (
      <>
        {asks}, <span className="keep">{own}</span>
      </>
    ),
    line: `${asks}, ${own}`,
    short: withTime(`You offered ${money(offered)}`),
  };
}

/** What this person had offered before the other side asked for more. It stands only in the whole negotiation. */
function useOffered(offerId: string | undefined): number | undefined {
  const { data } = useAnswer(
    'GET /v1/offers/{offerId}',
    offerId === undefined ? 'skip' : { path: { offerId } },
    { goodFor: NAME_MS },
  );
  const turns = data?.turns ?? [];
  return turns[turns.findIndex(({ id }) => id === offerId) - 1]?.amountCents;
}

interface AnswerProps {
  wait: Wait;
  card: CardLook;
  isMain?: boolean;
  onOpen: LineProps['onOpen'];
}

/** The one button of a line. A yes never happens with the first tap: a sheet says before what it does. */
function Answer({ wait, card, isMain = false, onOpen }: AnswerProps) {
  const kind = isMain ? 'main' : 'second';
  const button = (label: string, how: { href: string } | { onTap: () => void }) => (
    <Button kind={kind} {...how}>
      {label}
      <span className="sr">, {card.name}</span>
    </Button>
  );
  switch (wait.kind) {
    case 'message':
      return button('Read', { href: hrefOf(wait) });
    case 'send_back':
    case 'pay':
      return button('See the purchase', { href: hrefOf(wait) });
    case 'done':
      return <HandOver offer={wait.offer} card={card} kind={kind} />;
    case 'counter':
    case 'offer':
    case 'hold':
    case 'shown':
    case 'stuck':
      break;
  }
  const { offer } = wait;
  const opens = (what: Sheet) => ({ onTap: () => onOpen({ what, offer, card }) });
  if (wait.kind === 'hold') return button('Show the seller', opens('hold'));
  if (wait.kind === 'shown' && offer.threadId !== null && offer.canWrite) {
    return button('Message', { href: `/deals/messages/${offer.threadId}` });
  }
  if (wait.kind === 'shown' || wait.kind === 'stuck') {
    return button('See the offer', { href: hrefOf(wait) });
  }
  // This one charges a payment card, and its sheet says how much.
  if (offer.channel === 'online' && offer.you === 'buyer') {
    return button(`Buy it for ${money(totalOf(offer))}`, opens('buy'));
  }
  return button(`Accept ${money(offer.amountCents)}`, opens('yes'));
}

/** The owner of a card that was only shown says that the buyer has it. */
function HandOver({
  offer,
  card,
  kind,
}: {
  offer: Offer;
  card: CardLook;
  kind: 'main' | 'second';
}) {
  const { done } = useAnswers();
  const finish = useHandOver(offer, done);
  return (
    <>
      <Button kind={kind} isBusy={done.isSending} onTap={finish} needsConnection>
        It is done
        <span className="sr">, {card.name}</span>
      </Button>
      <Refused by={done} />
    </>
  );
}

/** One quiet line: how many answers this person waits for, or how much more there is than what is in view. */
function OwnOffers({
  data,
  more,
  known,
}: {
  data: Waiting;
  more: number;
  known: WaitsProps['known'];
}) {
  const hasColumns = useHasColumns();
  const { count, offers } = data.theirs;
  const text = restText(more, count);
  if (text === undefined) return null;
  return (
    <Link className="home-own" href="/deals">
      <span>{text}</span>
      {hasColumns && more <= 0 && (
        <span className="home-each">
          {offers.slice(0, OWN_IN_VIEW).map((offer) => (
            <OwnOffer key={offer.id} offer={offer} known={known} />
          ))}
        </span>
      )}
      <Icon name="forward" />
    </Link>
  );
}

function OwnOffer({ offer, known }: { offer: Offer; known: WaitsProps['known'] }) {
  const { name, isGuess } = useCard(offer, known);
  return (
    <span className={isGuess ? 'guess' : undefined}>
      {name} <span className="keep">{money(offer.amountCents)},</span>{' '}
      <TimeLeft until={offer.expiresAt} />
    </span>
  );
}
