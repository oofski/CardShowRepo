'use client';
import type { ReactNode } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import { now } from '../../api/clock.ts';
import type { BidForSeller, Offer } from '../../api/schema.ts';
import type { Asked } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { useIsHere } from '../../here.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Loading } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { useSettings, useShop } from '../../person.tsx';
import { go, Link } from '../../router.tsx';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { amountText, spanText } from '../../text/states.ts';
import { beginCard } from '../capture/begin-card.ts';
import {
  askedOf,
  type InGrade,
  leadOf,
  type Market,
  type Mine,
  type Slab,
  slabName,
  waitingElsewhere,
  waitingOf,
} from './rules.ts';
import type { Waiting } from './use-waiting.ts';

interface DoesProps {
  market: Market;
  slab: Slab;
  mine: readonly Mine[];
  /** In all grades. */
  own: readonly InGrade[];
  waiting: Waiting;
  /** Loads what says which cards are the own ones. Left out when the page knows them. */
  onAgain: (() => void) | undefined;
  payments: boolean;
  /** Somebody would buy one, at whatever price. */
  hasBids: boolean;
  /** A bid is on its way through the API. */
  isSelling: boolean;
  onSell: (bid: BidForSeller) => unknown;
  onPrice: () => unknown;
  onAlert: () => void;
  onGrade: (slab: Slab) => void;
}

/** One part of the page did not come. The rest of it is there. */
export function Missing({ text, by }: { text: string; by: Asked<unknown> }) {
  return (
    <p className="market-missing" role="alert">
      {text}{' '}
      <Button isBusy={by.isLoading} onTap={by.reload}>
        Try again
      </Button>
    </p>
  );
}

interface Part {
  main: ReactNode;
  /** What somebody has to know before they press it. */
  text: ReactNode;
  /** Beside it. The first one is a button, the next only words. */
  more: ReactNode[];
}

const WE_TELL = 'We tell people who want it at your price.';

/** The one thing to do with this card now, what has to be known for it, and what else there is to do. */
export function Does(props: DoesProps) {
  const { market, slab, mine, own, waiting, payments, hasBids, isSelling } = props;
  const { onAgain, onSell, onPrice, onAlert, onGrade } = props;
  const { card, sealedProduct } = market;
  const shop = useShop();
  const times = useSettings()?.times;
  const isHere = useIsHere();
  const accept = useSend('POST /v1/offers/{offerId}/accept', {
    refresh: [...ABOUT_SALES, 'GET /v1/items'],
  });

  const about = { now: now(), payments };
  const { offers } = waiting;
  const lead = leadOf({ mine, offers, bids: waiting.bids ?? [] }, about);
  const others = waitingOf(offers, mine, about).length - (lead.what === 'accept' ? 1 : 0);

  /** A yes holds the card and ends the other offers, so it is said before. */
  async function sayYes(offer: Offer): Promise<void> {
    const { other, channel, inCollection, amountCents, youGetCents } = offer;
    const name = other.displayName;
    const yes = `Accept ${money(amountCents)}`;
    const text = inCollection
      ? `The card is held for ${name} for ${spanText(times?.collectionHoldMinutes)}. The two of you arrange yourselves how to pay and hand it over: ${NO_MONEY_HERE}`
      : channel === 'online'
        ? `${name} pays ${amountText(offer)} at once, and you send the card.` +
          (youGetCents === null
            ? ''
            : ` You get ${money(youGetCents)} after fees, before the postage.`)
        : `The card is held for ${name} for ${spanText(times?.boothHoldMinutes)}. They pay at your booth. Other offers for it end.`;
    if (!(await ask({ title: `${yes}?`, text, yes, no: 'Not now' }))) return;
    const { answer } = await accept.send({ path: { offerId: offer.id } });
    if (answer === undefined || !isHere.current) return;
    go(answer.sale ? `/deals/sales/${answer.sale.id}` : `/deals/offers/${answer.id}`);
  }
  async function list(): Promise<void> {
    if (shop === undefined) return go('/sell'); // where they open one
    const isReady = card
      ? await beginCard(shop.sellerId, { card, slab })
      : sealedProduct &&
        (await beginCard(shop.sellerId, {
          box: { id: sealedProduct.id, name: cardName(market).line1 },
        }));
    if (isReady) go('/sell/type');
  }

  const listAnother = (
    <Button key="list" onTap={list}>
      List another
    </Button>
  );
  const changePrice = mine.some(({ isForSale, isOnHold }) => isForSale && !isOnHold) && (
    <Button key="price" kind="second" onTap={onPrice}>
      Change my price
    </Button>
  );
  function part(): Part {
    switch (lead.what) {
      case 'accept': {
        const { offer } = lead;
        return {
          main: (
            <Button
              kind="main"
              isBusy={accept.isSending}
              onTap={() => sayYes(offer)}
              needsConnection
            >
              Accept {money(offer.amountCents)}
            </Button>
          ),
          text: (
            <>
              <Link className="market-quiet" href={`/deals/offers/${offer.id}`}>
                {offer.other.displayName}
              </Link>
              , <TimeLeft until={offer.expiresAt} onEnd={waiting.reload} />
            </>
          ),
          more: [changePrice, listAnother],
        };
      }
      case 'sell': {
        const { bid } = lead;
        const gets =
          bid.youGetCents === null ? '' : `. You get ${money(bid.youGetCents)} after fees.`;
        return {
          main: (
            <Button kind="main" isBusy={isSelling} onTap={() => onSell(bid)} needsConnection>
              Sell for {money(bid.amountCents)}
            </Button>
          ),
          text: `${bid.bidder?.displayName ?? 'Anonymous'}${gets}`,
          more: [changePrice, listAnother],
        };
      }
      case 'held': {
        const { offer } = lead;
        const until = offer?.hold?.expiresAt;
        return {
          main: (
            <Button
              kind="main"
              href={offer ? `/deals/offers/${offer.id}` : `/inventory/${mine[0]?.id}`}
            >
              {offer ? 'Open the offer' : 'Open my card'}
            </Button>
          ),
          text: offer ? (
            <>
              On hold for {offer.other.displayName} at {money(offer.amountCents)}
              {until && (
                <>
                  , <TimeLeft until={until} onEnd={waiting.reload} />
                </>
              )}
            </>
          ) : (
            'Somebody has it on hold.'
          ),
          more: [listAnother],
        };
      }
      case 'booth':
        return {
          main: (
            <Button kind="main" href="/seller/tables">
              Add my booth
            </Button>
          ),
          text: 'Add your booth so buyers can find it.',
          more: [changePrice],
        };
      case 'publish':
        return {
          main: (
            <Button kind="main" href={`/inventory/${lead.mine.id}`}>
              Put mine up for sale
            </Button>
          ),
          text: lead.mine.isComingSoon
            ? 'Buyers see yours as “Coming soon”.'
            : 'You have one that is not for sale yet.',
          more: [listAnother],
        };
      case 'price': {
        const at = mine.find((one) => one.isForSale && !one.isOnHold && one.place)?.place;
        return {
          main: (
            <Button kind="main" onTap={onPrice}>
              Change my price
            </Button>
          ),
          text: `${payments && !hasBids ? 'No bids yet. ' : ''}${at ? `Buyers find yours ${at}` : 'Yours is for sale'}.`,
          more: [
            <Button key="list" kind="second" onTap={list}>
              List another
            </Button>,
          ],
        };
      }
      case 'list':
        return {
          main: (
            <Button kind="main" onTap={list}>
              List yours
            </Button>
          ),
          text: payments && !hasBids ? `No bids yet. ${WE_TELL}` : WE_TELL,
          more: [
            card && (
              <Button key="alert" kind="second" onTap={onAlert}>
                Add price alert
              </Button>
            ),
          ],
        };
    }
  }

  // Its room is there from the start. It must not say one thing, and another when somebody is about to tap.
  if (!waiting.isKnown || onAgain) {
    return (
      <div className="market-does" aria-busy="true">
        <Loading onAgain={onAgain ?? waiting.reload} />
      </div>
    );
  }
  const { main, text, more } = part();
  const asked = askedOf(offers, mine, about);
  const elsewhere = waitingElsewhere(offers, own, slab, about);
  return (
    <div className="market-does">
      {main}
      <p className="market-know">{text}</p>
      {(asked.length > 0 || elsewhere.length > 0) && (
        <div className="market-also">
          {asked.map(({ id, other, amountCents, expiresAt }) => (
            <p key={id}>
              You asked{' '}
              <Link className="market-quiet" href={`/deals/offers/${id}`}>
                {other.displayName}
              </Link>{' '}
              for {money(amountCents)}, <TimeLeft until={expiresAt} onEnd={waiting.reload} />
            </p>
          ))}
          {elsewhere.map(({ slab: one, best, count }) => (
            <Button key={slabName(one)} onTap={() => onGrade(one)}>
              {count === 1 ? `Offer ${money(best.amountCents)}` : `${count} offers`} waiting for{' '}
              {slabName(one)}
            </Button>
          ))}
        </div>
      )}
      {more}
      {others > 0 && (
        <Button key="others" href="/deals">
          {others} {lead.what === 'accept' ? 'more ' : ''}
          {others === 1 ? 'offer' : 'offers'}
          {lead.what === 'accept' ? '' : ' waiting'}
        </Button>
      )}
      <div className="market-problems">
        <Refused by={accept} />
        {waiting.problem && <Missing {...waiting.problem} />}
      </div>
    </div>
  );
}
