'use client';
import './browse.css';

import { type ComponentProps, type ReactNode, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { OWN_OFFERS } from '../../api/queries.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Frame, fromWidth } from '../../parts/Frame.tsx';
import { Heart } from '../../parts/Heart.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { useMe, usePayments } from '../../person.tsx';
import { cardName } from '../../text/card-name.ts';
import { OfferSheet } from '../deals/OfferSheet.tsx';
import { WriteSheet } from '../deals/WriteSheet.tsx';
import { AboutCard } from './AboutCard.tsx';
import { useAccountFirst, useWish } from './account-first.ts';
import { BlockSeller } from './BlockSeller.tsx';
import { offerNote, ownOffer, ownOfferText } from './card-state.ts';
import { Gone } from './Gone.tsx';
import { Line, Menu, Share } from './Menu.tsx';
import { useIsOwn } from './own-shop.ts';
import { ReportSheet } from './ReportSheet.tsx';
import { useReadNews } from './use-read-news.ts';
import { WantSheet } from './WantSheet.tsx';

type Listing = Answer<'GET /v1/listings/{itemId}'>;
type Offer = Answer<'GET /v1/deals'>['deals'][number];

/** From here on the price stands beside the photo, as in card.css, and the main button below the price. */
const useIsWide = fromWidth(1_100);

/** What is open over the page, and what somebody had typed there before they signed in. */
type Open =
  | ({ what: 'offer' } & ComponentProps<typeof OfferSheet>['typed'])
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
  const first = useAccountFirst();
  const isWide = useIsWide();
  useReadNews(id);
  // Sold, taken down, or a link that is cut. Nobody but its seller learns which.
  const isGone = error?.status === 404 || error?.status === 400;
  // Whoever types a message at this moment keeps it until they close the sheet.
  if (isGone && (data === undefined || open === undefined)) return <Gone id={id} last={data} />;

  const name = data && cardName(data);
  const close = () => setOpen(undefined);
  const main = data && mainButton({ listing: data, isOwn, offer, payments, onOpen: setOpen });
  return (
    <Frame
      title={name?.line1 ?? 'Card'}
      isTitleHidden={name !== undefined}
      back="/cards"
      icons={data && <Icons listing={data} isOwn={isOwn} onOpen={setOpen} />}
      bar={!isWide && main}
    >
      <Loaded by={listing} shapes="page">
        {(found) => (
          <AboutCard
            listing={found}
            isOwn={isOwn}
            hasOffer={offer !== undefined}
            main={isWide && main}
            onAlert={() => first(() => setOpen({ what: 'want' }), { what: 'want', itemId: id })}
            onMessage={() => setOpen({ what: 'message' })}
            onBroken={listing.reload}
          />
        )}
      </Loaded>
      {data && (
        <>
          <OfferSheet
            listing={data}
            {...(open?.what === 'offer' && { typed: open })}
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
            <WantSheet
              card={data.card}
              like={data.slab ?? 'raw'}
              isOpen={open?.what === 'want'}
              onClose={close}
            />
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
  const { id } = listing;
  const { spoken } = cardName(listing);
  const isAdmin = useMe()?.isAdmin ?? false;
  const first = useAccountFirst();
  return (
    <>
      {!isOwn && <Heart target={{ itemId: id }} name={spoken} isInTop />}
      <Menu>
        <Share name={spoken} />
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

/**
 * The one thing to do with this card now, if there is one. It stands in the bar at the bottom or below the price, and
 * never in both. The sheet for an offer asks a stranger to sign in, and keeps what was typed.
 */
function mainButton({
  listing,
  isOwn,
  offer,
  payments,
  onOpen,
}: PartProps & { offer: Offer | undefined; payments: boolean }): ReactNode {
  if (isOwn) {
    return (
      <Button kind="main" href={`/inventory/${listing.id}`}>
        Open in my inventory
      </Button>
    );
  }
  if (offer !== undefined) {
    return (
      <Button kind="main" href={`/deals/offers/${offer.id}`}>
        {ownOfferText(offer)}
      </Button>
    );
  }
  if (offerNote(listing, payments) !== undefined) return undefined; // the page says why
  return (
    <Button kind="main" onTap={() => onOpen({ what: 'offer' })}>
      Make offer
    </Button>
  );
}
