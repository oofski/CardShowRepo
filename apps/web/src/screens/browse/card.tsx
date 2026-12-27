'use client';
import './browse.css';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { OWN_OFFERS } from '../../api/queries.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button, IconButton } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { useMe, usePayments } from '../../person.tsx';
import { cardName } from '../../text/card-name.ts';
import { OfferSheet } from '../deals/OfferSheet.tsx';
import { WriteSheet } from '../deals/WriteSheet.tsx';
import { AboutCard, productHref } from './AboutCard.tsx';
import { useAccountFirst, useWish } from './account-first.ts';
import { BlockSeller } from './BlockSeller.tsx';
import { offerNote, ownOffer, ownOfferText } from './card-state.ts';
import { Line, Menu, Share } from './Menu.tsx';
import { useIsOwn } from './own-shop.ts';
import { ReportSheet } from './ReportSheet.tsx';
import { useReadNews } from './use-read-news.ts';
import { WantSheet } from './WantSheet.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Offer = Answer<'GET /v1/deals'>['deals'][number];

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
  const isIn = useMe() !== undefined;
  const { data: deals } = useAnswer('GET /v1/deals', isIn ? OWN_OFFERS : 'skip');
  const offer = ownOffer(deals?.deals ?? [], id);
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
      bar={data && <Bar listing={data} isOwn={isOwn} offer={offer} onOpen={setOpen} />}
    >
      <Loaded by={listing} shapes="page">
        {(found) => (
          <AboutCard
            listing={found}
            isOwn={isOwn}
            hasOffer={offer !== undefined}
            onBroken={listing.reload}
          />
        )}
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
function Bar({ listing, isOwn, offer, onOpen }: PartProps & { offer: Offer | undefined }) {
  const payments = usePayments();
  if (isOwn) {
    return (
      <Button kind="main" href={`/inventory/${listing.id}`}>
        Open in my inventory
      </Button>
    );
  }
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

/** From the list where somebody has tapped it, which is older than the sale. */
function useKnown(id: string) {
  const queries = useQueryClient();
  const pagesOf = <R extends 'GET /v1/listings' | 'GET /v1/follows' | 'GET /v1/wants/matches'>(
    route: R,
  ) =>
    queries
      .getQueriesData<Answer<R> | { pages: Answer<R>[] }>({ queryKey: [route] })
      .flatMap(([, found]) => (found === undefined ? [] : 'pages' in found ? found.pages : found));
  const listings = [
    ...pagesOf('GET /v1/listings').flatMap((page) => page.listings),
    ...pagesOf('GET /v1/follows').flatMap(({ follows }) => follows.map(({ listing }) => listing)),
    ...pagesOf('GET /v1/wants/matches').flatMap(({ matches }) =>
      matches.map(({ listing }) => listing),
    ),
  ];
  return listings.find((listing) => listing?.id === id);
}

function Gone({ id, last }: { id: string; last: Listing | undefined }) {
  const listed = useKnown(id);
  const known = last ?? listed;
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
