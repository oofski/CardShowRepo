'use client';
import '../browse/browse.css';
import './collection.css';

import { useEffect, useRef, useState } from 'react';

import { useList } from '../../api/use-answer.ts';
import { Badge, CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { NotHere } from '../../parts/NotHere.tsx';
import { useMe } from '../../person.tsx';
import { back, goOver, Link, replace, useAddress } from '../../router.tsx';
import { cardName, numberOf } from '../../text/card-name.ts';
import { useAccountFirst, useWish } from '../browse/account-first.ts';
import { countText } from '../browse/filters.ts';
import { Line, Menu, sharePage } from '../browse/Menu.tsx';
import { useIsOwn } from '../browse/own-shop.ts';
import { ReportSheet } from '../browse/ReportSheet.tsx';
import { CollectionOffer } from './CollectionOffer.tsx';
import { askFor, type Collected, collectionHref, collectionTitle, factsOf } from './words.ts';

/** What somebody shows to everybody. It is no shop: nothing here has a price. Whoever wants a card makes an offer. */
export default function ShownCollection({ id }: { id: string }) {
  const handle = id.toLowerCase();
  const { query } = useAddress();
  const list = useList('GET /v1/collections/{handle}', askFor(handle));
  const isOwn = useMe()?.handle === handle;
  /** Of the shop that this person works for. They make no offer there, and report nothing. */
  const isOurs = useIsOwn(handle) || isOwn;
  const [reporting, setReporting] = useState<{ handle: string } | { itemId: string }>();
  /**
   * The offer sheet is open for this card, with what was typed before the sign-in. It stays when the card has just left the
   * collection, and says so.
   */
  const [offering, setOffering] = useState<{ itemId: string; amountCents?: number }>();
  /** Whether the large look is a step of this page. Somebody can also come with the link to one card. */
  const isStep = useRef(false);
  const [first] = list.data ?? [];
  const cardId = query.get('card');
  const cards = [
    ...new Map(list.data?.flatMap((page) => page.cards).map((card) => [card.id, card])).values(),
  ];
  const open = cards.find((card) => card.id === cardId);
  useWish(
    cardId ?? undefined,
    (wish) => {
      if (wish.what === 'offer' && open && takesOffers(open) && !isOurs) setOffering(wish);
    },
    open !== undefined,
  );
  const { hasMore, isLoadingMore, isMoreMissing, loadMore } = list;
  // The link to one card can be to one of the last.
  const isFurther = cardId !== null && open === undefined;
  useEffect(() => {
    if (isFurther && hasMore && !isLoadingMore && !isMoreMissing) loadMore();
  }, [isFurther, hasMore, isLoadingMore, isMoreMissing, loadMore]);

  if (list.error?.status === 404 || list.error?.status === 400) {
    return (
      <Frame title="Collection" back="/cards">
        {isOwn ? (
          <Empty text="Only you see your collection at the moment.">
            <Button kind="main" href="/collection">
              My collection
            </Button>
          </Empty>
        ) : (
          <NotHere text="There is no collection here. Perhaps its owner does not show it any more.">
            <Button kind="second" href="/cards">
              All cards
            </Button>
          </NotHere>
        )}
      </Frame>
    );
  }
  const title = first ? collectionTitle(first.owner.displayName) : 'Collection';
  const close = () => {
    if (isStep.current) back(collectionHref(handle));
    else replace(collectionHref(handle));
    isStep.current = false; // a second tap must not leave the collection
  };
  return (
    <Frame
      title={title}
      back="/cards"
      icons={
        <CollectionMenu handle={handle} isOwn={isOurs} onReport={() => setReporting({ handle })} />
      }
    >
      <Loaded by={list} shapes="tiles">
        {([page]) =>
          page && (
            <div className="stack">
              {isOwn && (
                <Note
                  kind="info"
                  text="This is how others see it."
                  action={{ label: 'My collection', href: '/collection' }}
                />
              )}
              <div className="line">
                <p className="muted">
                  @{page.owner.handle} · {countText({ count: page.total, isMore: false })}
                </p>
                <Button
                  icon="share"
                  onTap={() => sharePage({ name: title, path: collectionHref(handle) })}
                >
                  Share
                </Button>
              </div>
              {cards.length === 0 ? (
                <Empty text="No card is here right now." />
              ) : (
                <ul className="grid">
                  {cards.map((card) => (
                    <Tile
                      key={card.id}
                      card={card}
                      href={collectionHref(handle, card.id)}
                      onOpen={() => (isStep.current = true)}
                    />
                  ))}
                </ul>
              )}
              <More list={list} />
            </div>
          )
        }
      </Loaded>
      <Sheet
        title={open ? cardName(open).line1 : ''}
        isOpen={open !== undefined && reporting === undefined && offering === undefined}
        onClose={close}
      >
        {open && (
          <LargeCard
            card={open}
            isOwn={isOurs}
            onBroken={list.reload}
            onReport={() => setReporting({ itemId: open.id })}
            onOffer={() => setOffering({ itemId: open.id })}
          />
        )}
      </Sheet>
      {offering && first && (
        <CollectionOffer
          itemId={offering.itemId}
          name={first.owner.displayName}
          amountCents={offering.amountCents}
          isOpen
          onClose={() => setOffering(undefined)}
        />
      )}
      {reporting && (
        <ReportSheet about={reporting} isOpen isShownOnly onClose={() => setReporting(undefined)} />
      )}
    </Frame>
  );
}

function CollectionMenu({
  handle,
  isOwn,
  onReport,
}: {
  handle: string;
  isOwn: boolean;
  onReport: () => void;
}) {
  const isAdmin = useMe()?.isAdmin ?? false;
  const first = useAccountFirst();
  if (isOwn) return <></>;
  return (
    <Menu>
      <Line icon="flag" onTap={() => first(onReport)}>
        Report
      </Line>
      {isAdmin && (
        <Line icon="lock" href={`/admin/people/${handle}`}>
          Look at it as an admin
        </Line>
      )}
    </Menu>
  );
}

/** As in public/collection.tsx. A tap opens the large look. It has an address, so the back button closes it. */
function Tile({ card, href, onOpen }: { card: Collected; href: string; onOpen: () => void }) {
  const { line1, line2, line3 } = cardName(card);
  const front = card.photos.find(({ kind }) => kind === 'front');
  return (
    <li className="tile collected">
      <Link
        href={href}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          onOpen();
          goOver(href);
        }}
      >
        <div className="photo">
          <Picture src={front?.thumbnail} cut={front?.cut} number={numberOf(card)} isNumberSaid />
          {card.listingId !== null && <Badge kind="good">For sale</Badge>}
        </div>
        <div className="body">
          <CardBadges of={card} />
          <h2 className="name">{line1}</h2>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
        </div>
      </Link>
    </li>
  );
}

/** An answer that this phone has from before has no word about it. */
const takesOffers = (card: Collected): boolean => Boolean(card.takesOffers);

function LargeCard({
  card,
  isOwn,
  onBroken,
  onReport,
  onOffer,
}: {
  card: Collected;
  isOwn: boolean;
  onBroken: () => void;
  onReport: () => void;
  onOffer: () => void;
}) {
  const { spoken } = cardName(card);
  const { line2, line3 } = cardName({ ...card, serial: null }); // it stands below
  const first = useAccountFirst();
  return (
    <div className="collected-large">
      <Photos name={spoken} photos={card.photos} number={numberOf(card)} onBroken={onBroken} />
      <div className="stack">
        <p>{[line2, line3].filter(Boolean).join(' · ')}</p>
        <dl className="facts">
          {factsOf(card).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {card.listingId !== null ? (
          <Button kind="main" href={`/items/${card.listingId}`}>
            For sale: see the price
          </Button>
        ) : !takesOffers(card) ? (
          <p className="muted">It is only shown here, and not for sale.</p>
        ) : isOwn ? (
          <p className="muted">It has no price. Others can make you an offer here.</p>
        ) : (
          <>
            <p className="muted">It has no price. You can make an offer.</p>
            <Button kind="main" onTap={onOffer}>
              Make offer
            </Button>
          </>
        )}
        {!isOwn && (
          <Button icon="flag" onTap={() => first(onReport)}>
            Report this card
          </Button>
        )}
      </div>
    </div>
  );
}
