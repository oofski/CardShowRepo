'use client';
import './collection.css';

import { useEffect, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { mustReload } from '../../offline/copy.ts';
import type { AddEntry } from '../../offline/entries.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { Badge, CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Icon } from '../../parts/icons.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { cardName, numberOf } from '../../text/card-name.ts';
import { NO_MONEY_HERE } from '../../text/no-money.ts';
import { countText } from '../browse/filters.ts';
import { sharePage } from '../browse/Menu.tsx';
import { AskForNews } from '../people/AskForNews.tsx';
import { nameOf } from '../stock/stock.ts';
import { PartOfWatching } from './PartOfWatching.tsx';
import { SentSwitch } from './SentSwitch.tsx';
import { collectionHref, collectionTitle } from './words.ts';

type Page = Answer<'GET /v1/me/collection'>;
type Card = Page['cards'][number];

/** The worker needs a few seconds for a picture. After two minutes something is wrong, and looking does not help. */
const LOOK_EVERY_MS = 3_000;
const LOOK_FOR_MS = 120_000;
const SHOWN = 'Everyone can see it';
const STAYS = 'What is for sale stays in your shop.';

/** The cards that somebody keeps, whether they sell anything or not. */
export default function OwnCollection() {
  const [isMaking, setMaking] = useState(false);
  const [isLate, setLate] = useState(false);
  const list = useList(
    'GET /v1/me/collection',
    {},
    { every: isMaking && !isLate ? LOOK_EVERY_MS : undefined },
  );
  const cards = [
    ...new Map(list.data?.flatMap((page) => page.cards).map((card) => [card.id, card])).values(),
  ];
  const isMakingNow = cards.some(isInWork);
  if (isMakingNow !== isMaking) setMaking(isMakingNow);
  useEffect(() => {
    if (!isMaking) return;
    const timer = setTimeout(() => setLate(true), LOOK_FOR_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [isMaking]);
  const waiting = useWaiting().filter(
    (one): one is AddEntry =>
      one.kind === 'add' && one.isForCollection === true && one.state !== 'done',
  );
  /** Whoever works for the shop of somebody else has a collection of their own, and none of its cards can be there. */
  const ownsShop = useMe()?.sellers.some(({ role }) => role === 'owner') ?? false;
  const isEmpty = ({ count }: Page) => count === 0 && waiting.length === 0;
  const isForSale = cards.some(({ visibility }) => visibility !== 'private');
  const take = (kind: 'main' | 'second') => (
    <Button kind={kind} icon="camera" href="/collection/new">
      Take a picture
    </Button>
  );
  const unsent = waiting.length > 0 && (
    <ul className="grid">
      {waiting.map((entry) => (
        <Unsent key={entry.id} entry={entry} />
      ))}
    </ul>
  );
  return (
    <Frame title="My collection" under={<PartOfWatching here="/collection" />}>
      <div className="stack">
        <Loaded by={list} shapes="tiles">
          {([page]) =>
            page && (
              <div className="stack">
                {/* It stays shown when its last card is sold or deleted, and then everybody sees the next one. */}
                {(page.count > 0 || page.isShown) && (
                  <State
                    isShown={page.isShown}
                    takesOffers={page.takesOffers !== false}
                    isEmpty={page.count === 0}
                    isInShop={ownsShop}
                    isForSale={isForSale}
                  />
                )}
                {page.count > 0 && page.isShown && page.takesOffers !== false && (
                  <AskForNews after="collection" />
                )}
                {isEmpty(page) ? (
                  <>
                    <Empty text="Keep the cards that you are proud of. Take a picture, and it becomes a clean studio picture.">
                      {take('main')}
                    </Empty>
                    <p className="muted">
                      {page.isShown
                        ? 'Everyone can see your collection. The next card shows at once.'
                        : 'Only you see your collection, until you show it to everyone.'}
                    </p>
                  </>
                ) : (
                  <>
                    <div className="line">
                      <p className="how-many" role="status">
                        <b>{countText({ count: page.count + waiting.length, isMore: false })}</b>
                      </p>
                      {take('second')}
                    </div>
                    {unsent}
                    <ul className="grid">
                      {cards.map((card) => (
                        <Tile key={card.id} card={card} isAmongShown={page.isShown} />
                      ))}
                    </ul>
                    <More list={list} />
                  </>
                )}
                {ownsShop && (
                  <p className="muted">
                    A card of your inventory can be here too. Open it in{' '}
                    <Link href="/inventory">your inventory</Link>, and switch on “Show it in my
                    collection”.
                  </p>
                )}
              </div>
            )
          }
        </Loaded>
        {/* Nobody knows the other cards without a connection, and a new one waits on the phone until there is one. */}
        {list.data === undefined && list.error !== null && <div>{take('main')}</div>}
        {list.data === undefined && unsent}
      </div>
    </Frame>
  );
}

const isInWork = ({ photos }: Card) => photos.some(({ status }) => status === 'processing');

interface StateProps {
  isShown: boolean;
  /** An answer that this phone has from before does not say it, and then nobody has switched it off. */
  takesOffers: boolean;
  isEmpty: boolean;
  /** Its owner has a shop. */
  isInShop: boolean;
  /** Others see one of its cards in the shop, whatever its owner says here. */
  isForSale: boolean;
}

/** Who sees it, whether people can make offers, and the one button for all of it. */
function State({ isShown, takesOffers, isEmpty, isInShop, isForSale }: StateProps) {
  const me = useMe();
  const refresh = [
    'GET /v1/me',
    'GET /v1/me/collection',
    'GET /v1/collections/{handle}',
    'GET /v1/items/{itemId}',
    'GET /v1/listings/{itemId}',
    'GET /v1/sellers/{handle}/ratings',
    'GET /v1/deals', // offers end with it
    'GET /v1/offers/{offerId}',
  ] as const;
  const show = useSend('POST /v1/me/collection/show', { refresh });
  const hide = useSend('POST /v1/me/collection/hide', { refresh });
  const offers = useSend('PATCH /v1/me/collection', { refresh });
  const [isAsking, setAsking] = useState(false);
  if (me === undefined) return null; // the app lets nobody in without an account
  const { handle, displayName } = me;
  const page = { name: collectionTitle(displayName), path: collectionHref(handle) };
  /** An offer. Whoever works in a shop answers it too, as every other one. */
  const onlyYou = isInShop ? 'Only your shop sees it' : 'Only you see it';

  async function showIt(): Promise<void> {
    const { error } = await show.send({});
    if (error !== undefined) return;
    setAsking(false);
    if (isInShop) mustReload(); // each of its cards says who sees it
    toast('Everyone can see your collection now.');
  }
  async function hideIt(): Promise<void> {
    const { error } = await hide.send({});
    if (error !== undefined) return;
    if (isInShop) mustReload();
    toast(`Only you see your collection now.${isForSale ? ` ${STAYS}` : ''}`);
  }
  async function takeOffers(isOn: boolean): Promise<boolean> {
    const { error } = await offers.send({ body: { takesOffers: isOn } });
    if (error !== undefined) return false;
    toast(
      isOn
        ? 'Your collection takes offers again.'
        : 'Your collection takes no offers now. Open ones have ended.',
    );
    return true;
  }
  return (
    <section className="panel stack tight" aria-label="Who can see it">
      <div className="collection-state">
        <div>
          <Icon name={isShown ? 'check' : 'lock'} />
          <div>
            <h2>
              {isShown ? SHOWN : isInShop ? 'Only you see your collection' : 'Only you see it'}
            </h2>
            {isShown ? (
              <Link className="out" href={page.path}>
                See it as others do
              </Link>
            ) : (
              isForSale && <p className="muted">{STAYS}</p>
            )}
          </div>
        </div>
        <div className="collection-ways">
          {isShown ? (
            <>
              {!isEmpty && (
                <Button kind="main" icon="share" onTap={() => sharePage(page)}>
                  Share
                </Button>
              )}
              <Button kind="second" isBusy={hide.isSending} onTap={hideIt} needsConnection>
                Hide it
              </Button>
            </>
          ) : (
            <Button kind="main" onTap={() => setAsking(true)} needsConnection>
              Show it to everyone
            </Button>
          )}
        </div>
      </div>
      <Refused by={hide} onAgain={hideIt} />
      <SentSwitch
        label="Take offers"
        hint={`People can make you an offer for a card that you show. ${onlyYou}. When you switch this off or hide the collection, open offers end.`}
        isOn={takesOffers}
        onSend={takeOffers}
      />
      <Refused by={offers} />
      <Sheet title="Show your collection?" isOpen={isAsking} onClose={() => setAsking(false)}>
        <div>
          <h3>Everyone sees</h3>
          <ul className="collection-seen">
            <Seen>
              Your name, {displayName}, and your short name, @{handle}
            </Seen>
            <Seen>The pictures of the front and the back of each card</Seen>
            <Seen>What each card is, its grade and its serial number</Seen>
          </ul>
        </div>
        <div>
          <h3>Other buyers and sellers never see</h3>
          <ul className="collection-seen never">
            <Seen isNever>What a card has cost you</Seen>
            <Seen isNever>Your phone number and your email</Seen>
          </ul>
        </div>
        <div>
          <h3>Offers</h3>
          <p>
            {takesOffers
              ? `People can make you an offer for a card. ${onlyYou}, and you can say no. When you say yes, the two of you arrange yourselves how to pay and hand it over: ${NO_MONEY_HERE} You can switch offers off in your collection, or for one card.`
              : 'You take no offers. You can switch them on in your collection.'}
          </p>
        </div>
        <p>
          The certificate number of a graded card can be read in its picture. Cards that you add
          later show too. You can hide everything again at any time.
        </p>
        <Refused by={show} onAgain={showIt} />
        <Button kind="main" isBusy={show.isSending} onTap={showIt} needsConnection>
          Show it to everyone
        </Button>
      </Sheet>
    </section>
  );
}

function Seen({ isNever = false, children }: { isNever?: boolean; children: React.ReactNode }) {
  return (
    <li>
      <Icon name={isNever ? 'close' : 'check'} />
      <span>{children}</span>
    </li>
  );
}

/** What its owner has to know about a card before anything else. `isAmongShown`: everybody sees the others. */
function badgeOf(
  { removal, visibility, saleState, card, sealedProduct, isShownInCollection }: Card,
  isAmongShown: boolean,
) {
  if (removal) return <Badge kind="bad">Taken down by us</Badge>;
  // It has no name yet, or its slab has the number of one that we have taken down.
  const isUnnamed = card === null && sealedProduct === null;
  if (isUnnamed || (isAmongShown && !isShownInCollection)) {
    return <Badge kind="warn">Only you see it</Badge>;
  }
  if (saleState === 'reserved') return <Badge kind="warn">On hold</Badge>;
  if (visibility === 'teaser') return <Badge>Coming soon</Badge>;
  return visibility !== 'private' && <Badge kind="good">For sale</Badge>;
}

function Tile({ card, isAmongShown }: { card: Card; isAmongShown: boolean }) {
  const isOfShop = useMe()?.sellers.some(({ sellerId }) => sellerId === card.sellerId) ?? false;
  const { line1, line2, line3 } = cardName(card);
  const front = card.photos.find(({ kind, links }) => kind === 'front' && links !== null);
  return (
    <li className="tile collected">
      <Link href={`${isOfShop ? '/inventory' : '/collection'}/${card.id}`}>
        <div className="photo">
          <Picture
            src={front?.links?.thumbnail}
            cut={front?.cut}
            number={numberOf(card)}
            isNumberSaid
            {...(isInWork(card) && { why: 'We are making the picture' })}
          />
          {badgeOf(card, isAmongShown)}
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

/** A card that only this phone knows so far. */
function Unsent({ entry: { id, title, body } }: { entry: AddEntry }) {
  const known = body.cardId === undefined ? nameOf(body) : undefined;
  const { line1, line2, line3 } = known ? cardName(known) : { line1: title, line2: '', line3: '' };
  return (
    <li className="tile collected">
      <Link href={`/collection/${id}`}>
        <div className="photo">
          <Picture src={null} number={known && numberOf(known)} isNumberSaid why="Not sent yet" />
        </div>
        <div className="body">
          {known && <CardBadges of={known} />}
          <h2 className="name">{line1}</h2>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
        </div>
      </Link>
    </li>
  );
}
