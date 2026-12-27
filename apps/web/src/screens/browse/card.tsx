'use client';
import './browse.css';

import { certPage } from '@app/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { OWN_OFFERS } from '../../api/queries.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { CardBadges } from '../../parts/Badge.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import { Photos } from '../../parts/Photos.tsx';
import { Price } from '../../parts/Price.tsx';
import { useMe, usePayments } from '../../person.tsx';
import { cardName, gradeText } from '../../text/card-name.ts';
import { OfferSheet } from '../deals/OfferSheet.tsx';
import { WriteSheet } from '../deals/WriteSheet.tsx';
import { useAccountFirst, useWish } from './account-first.ts';
import { BlockSeller } from './BlockSeller.tsx';
import { offerNote, ownOffer, ownOfferText } from './card-state.ts';
import { HighBid } from './HighBid.tsx';
import { Line, Menu, Share } from './Menu.tsx';
import { useIsOwn } from './own-shop.ts';
import { Place } from './Place.tsx';
import { ReportSheet } from './ReportSheet.tsx';
import { SoldPrices } from './SoldPrices.tsx';
import { useReadNews } from './use-read-news.ts';
import { WantSheet } from './WantSheet.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;

/** What is open over the page, and what somebody had typed there before they signed in. */
type Open =
  | { what: 'offer'; amountCents?: number }
  | { what: 'message'; text?: string }
  | { what: 'want' | 'report' };

export default function Card({ id }: { id: string }) {
  const listing = useAnswer('GET /v1/listings/{itemId}', { path: { itemId: id } });
  const { data, error } = listing;
  const [open, setOpen] = useState<Open>();
  const isOwn = useIsOwn(data?.seller.handle);
  const payments = usePayments();
  const openAgain = (wish: Open) => {
    // It can have gone on hold while somebody signed in, and the page says so.
    const mayOffer = data !== undefined && offerNote(data, payments) === undefined;
    if (wish.what !== 'offer' || mayOffer) setOpen(wish);
  };
  useWish(id, openAgain, data !== undefined);
  useReadNews(id);
  // Sold, taken down, or a link that is cut. Nobody but its seller learns which.
  const isGone = error?.status === 404 || error?.status === 400;
  // Whoever types a message at this moment keeps it until they close the sheet.
  if (isGone && (data === undefined || open === undefined)) return <Gone id={id} last={data} />;

  const name = data && cardName(data);
  const close = () => setOpen(undefined);
  return (
    <Frame
      title={name?.line1 ?? 'Card'}
      isTitleHidden={name !== undefined}
      back="/cards"
      icons={data && <Icons listing={data} isOwn={isOwn} onOpen={setOpen} />}
      bar={data && <Bar listing={data} isOwn={isOwn} onOpen={setOpen} />}
    >
      <Loaded by={listing} shapes="page">
        {(found) => <About listing={found} isOwn={isOwn} onBroken={listing.reload} />}
      </Loaded>
      {data && (
        <>
          <OfferSheet
            listing={data}
            {...(open?.what === 'offer' &&
              open.amountCents !== undefined && { amountCents: open.amountCents })}
            isOpen={open?.what === 'offer' && !isOwn}
            onClose={close}
          />
          <WriteSheet
            itemId={id}
            {...(open?.what === 'message' && open.text !== undefined && { text: open.text })}
            isOpen={open?.what === 'message' && !isOwn}
            onClose={close}
          />
          <ReportSheet about={{ itemId: id }} isOpen={open?.what === 'report'} onClose={close} />
          {data.card && (
            <WantSheet card={data.card} isOpen={open?.what === 'want'} onClose={close} />
          )}
        </>
      )}
    </Frame>
  );
}

interface PartProps {
  listing: Listing;
  isOwn: boolean;
  onOpen: (open: Open) => void;
}

function Icons({ listing, isOwn, onOpen }: PartProps) {
  const { id, card } = listing;
  const { spoken } = cardName(listing);
  const isAdmin = useMe()?.isAdmin ?? false;
  const first = useAccountFirst();
  return (
    <>
      {!isOwn && <Heart target={{ itemId: id }} name={spoken} isInTop />}
      <Menu>
        <Share name={spoken} />
        {card && (
          <Line
            icon="bell"
            onTap={() => first(() => onOpen({ what: 'want' }), { what: 'want', itemId: id })}
          >
            Tell me about others like this one
          </Line>
        )}
        {!isOwn && (
          <Line icon="flag" onTap={() => first(() => onOpen({ what: 'report' }))}>
            Report
          </Line>
        )}
        {!isOwn && <BlockSeller itemId={id} />}
        {isAdmin && (
          <Line icon="lock" href={`/admin/items/${id}`}>
            Look at it as an admin
          </Line>
        )}
      </Menu>
    </>
  );
}

/** The one thing to do. The sheets for an offer and a message ask a stranger to sign in, and keep what was typed. */
function Bar({ listing, isOwn, onOpen }: PartProps) {
  const payments = usePayments();
  const isIn = useMe() !== undefined;
  const { data } = useAnswer('GET /v1/deals', isIn ? OWN_OFFERS : 'skip');
  if (isOwn) {
    return (
      <Button kind="main" href={`/inventory/${listing.id}`}>
        Open in my inventory
      </Button>
    );
  }
  const offer = ownOffer(data?.deals ?? [], listing.id);
  const write = () => onOpen({ what: 'message' });
  if (offer === undefined && offerNote(listing, payments) !== undefined) {
    return (
      <Button kind="main" icon="message" onTap={write}>
        Message the seller
      </Button>
    );
  }
  return (
    <>
      {offer === undefined ? (
        <Button kind="main" onTap={() => onOpen({ what: 'offer' })}>
          Make offer
        </Button>
      ) : (
        <Button kind="main" href={`/deals/offers/${offer.id}`}>
          {ownOfferText(offer)}
        </Button>
      )}
      <IconButton icon="message" label="Message the seller" onTap={write} />
    </>
  );
}

interface AboutProps {
  listing: Listing;
  isOwn: boolean;
  onBroken: () => void;
}

function About({ listing, isOwn, onBroken }: AboutProps) {
  const payments = usePayments();
  const isIn = useMe() !== undefined;
  const { data } = useAnswer('GET /v1/deals', isIn ? OWN_OFFERS : 'skip');
  const hasOffer = ownOffer(data?.deals ?? [], listing.id) !== undefined;
  const { line1, line2, line3, spoken } = cardName(listing);
  const { card, seller, slab, photos } = listing;
  const note = isOwn || hasOffer ? undefined : offerNote(listing, payments);
  return (
    <div className="stack">
      <Photos name={spoken} photos={photos} onBroken={onBroken} />
      <section>
        <CardBadges of={listing} />
        <h2 className="page-name">{line1}</h2>
        <p className="muted">{[line2, line3].filter(Boolean).join(' · ')}</p>
        <div className="line price-line">
          <Price price={listing.price} isLarge />
          {payments && <HighBid listing={listing} isOwn={isOwn} />}
        </div>
        {note && <p>{note}</p>}
      </section>
      <Place listing={listing} />
      <section className="panel">
        <PersonLine person={seller} href={`/sellers/${seller.handle}`}>
          <Button href={`/sellers/${seller.handle}`}>See all cards</Button>
        </PersonLine>
      </section>
      {card && <Details listing={listing} />}
      {card && (
        <SoldPrices
          cardId={card.id}
          copy={
            slab === null
              ? { raw: 'true' }
              : slab.grade === null
                ? {}
                : { grader: slab.grader, grade: slab.grade }
          }
        />
      )}
      <Button href={productHref(listing)}>Others like this one</Button>
    </div>
  );
}

function Details({ listing: { card, slab, serial } }: { listing: Listing }) {
  const facts = [
    ['Grade', gradeText(slab) ?? 'Not graded'],
    ['Number of the slab', slab?.certNumber],
    ['Serial number', serial],
    ['Rookie card', card?.isRookie ? 'Yes' : null],
    ['Autograph', card?.isAutograph ? 'Yes' : null],
  ].filter(([, value]) => Boolean(value));
  return (
    <section className="panel stack tight">
      <h2>Details</h2>
      <dl className="facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {slab?.certNumber && (
        <>
          <a
            className="out"
            href={certPage(slab.grader, slab.certNumber)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Look it up at {slab.grader}
          </a>
          <p className="hint">
            A number that fits is no proof: fakes copy real numbers. Compare the photo.
          </p>
        </>
      )}
    </section>
  );
}

/** Every copy of the same card or box. */
const productHref = ({ card, sealedProduct }: Pick<Listing, 'card' | 'sealedProduct'>): string =>
  card ? `/cards/${card.id}` : `/boxes/${sealedProduct?.id}`;

function Gone({ id, last }: { id: string; last: Listing | undefined }) {
  const queries = useQueryClient();
  // Somebody has tapped it in a list that is older than the sale.
  const lists = queries.getQueriesData<{ pages: Answer<'GET /v1/listings'>[] }>({
    queryKey: ['GET /v1/listings'],
  });
  const known =
    last ??
    lists
      .flatMap(([, list]) => list?.pages ?? [])
      .flatMap(({ listings }) => listings)
      .find((one) => one.id === id);
  return (
    <Frame title="Card" back="/cards">
      <Empty text="This card is not for sale any more.">
        {known && (
          <Button kind="main" href={productHref(known)}>
            Look for others
          </Button>
        )}
        <Button href="/cards">All cards</Button>
      </Empty>
    </Frame>
  );
}
