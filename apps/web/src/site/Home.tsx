import type { Answer } from '../api/call.ts';
import { CardBadges } from '../parts/Badge.tsx';
import { Icon } from '../parts/icons.tsx';
import { Price } from '../parts/Price.tsx';
import { cardName, numberOf } from '../text/card-name.ts';
import { Still, StillStyle } from '../public/Still.tsx';
import { placeText, tableText } from '../text/place.ts';
import { showDays } from '../text/times.ts';
import {
  End,
  FourThings,
  Full,
  Hero,
  Loud,
  MainLink,
  More,
  OpenAllTheTime,
  Pair,
} from './parts.tsx';
import { Picture, Screen } from './Picture.tsx';
import { plansOf } from './plans.ts';
import { type Known, Site } from './Site.tsx';

type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Show = Answer<'GET /v1/shows'>['shows'][number];

/** The words of the founder, and where each line ends. */
const TAG_LINE = (
  <h1 className="tagline">
    The convenient <br />
    marketplace <br />
    for card shows.
  </h1>
);

export function Home({
  known,
  listings,
  shows,
  now,
  nonce,
}: {
  known: Known;
  /** As pick.ts has chosen them. None: this part is missing. */
  listings: readonly Listing[];
  shows: readonly Show[];
  now: number;
  /** Of the page, for the style of its cards. */
  nonce?: string | undefined;
}) {
  const { appName, isOpen, payments } = known;
  const limit = plansOf(known.plans)?.limit;
  const slab = <Picture name="slab" isFirst wide="min(36vw, 540px)" />;
  const later = isOpen
    ? payments === true
      ? ' Some cards also ship. Then the buyer pays online.'
      : ''
    : ' Paying online and shipping come later.';
  return (
    <Site known={known} here="/">
      {isOpen ? (
        <Hero picture={slab}>
          {TAG_LINE}
          <p className="lead">
            Your booth stays open before, during and after the show, so your inventory never stalls.
            Buyers see your cards at any time, and ask for the ones they want.
          </p>
          <form className="find" role="search" action="/cards">
            <div className="search">
              <Icon name="search" />
              <input
                type="search"
                name="q"
                aria-label="Search cards"
                placeholder="Player, set or number"
                autoComplete="off"
                enterKeyHint="search"
                maxLength={200}
              />
            </div>
            <button className="button main" type="submit">
              Find cards
            </button>
          </form>
          <p className="muted">Looking is free and needs no account.</p>
        </Hero>
      ) : (
        <Hero picture={slab}>
          {TAG_LINE}
          <p className="lead">
            Your booth stays open before, during and after the show, so your inventory never stalls.
            Buyers see your cards at any time, and ask for the ones they want. <b>Coming soon.</b>
          </p>
          <MainLink href="/waitlist">Join the waitlist</MainLink>
        </Hero>
      )}

      {shows.length > 0 && <Shows shows={shows} />}
      {listings.length > 0 && (
        <section className={shows.length > 0 ? 'part close' : 'part'}>
          <div className="in">
            <div className="over">
              <h2>Cards from sellers</h2>
              <More href="/cards">All cards</More>
            </div>
            <StillStyle nonce={nonce} cards={listings.map(stillOf)} />
            {/* A search engine would keep a card that is sold tomorrow. */}
            <ul className="grid" data-nosnippet>
              {listings.map((listing) => (
                <Tile
                  key={listing.id}
                  listing={listing}
                  now={now}
                  hasPayments={payments === true}
                />
              ))}
            </ul>
          </div>
        </section>
      )}

      <OpenAllTheTime title="Your booth never closes.">
        <p className="lead">A show lasts a weekend. Your cards can be seen all year.</p>
        <More href="/for-sellers">More for sellers</More>
      </OpenAllTheTime>
      <Pair isTurned>
        <div>
          <h2>One place for both sides of the booth.</h2>
          <FourThings
            things={[
              {
                title: 'Inventory',
                text: 'Sellers add their cards with a phone, and choose who can see each one.',
              },
              {
                title: 'Deals',
                text: `${isOpen && payments === true ? 'Buyers' : 'At the show, buyers'} send offers, and sellers accept, name another price or say no.`,
              },
              {
                title: 'Want lists',
                text: 'Buyers write down the cards that they look for, and hear when a seller lists one.',
              },
              {
                title: 'Payments',
                text: `The buyer pays the seller at the booth, and the app keeps a record of the sale.${later}`,
              },
            ]}
          />
        </div>
        <Screen name="app-offer" />
      </Pair>
      <Full picture={<Picture name="table" wide="min(92vw, 1240px)" />}>
        <h2>Buyers ask. You bring it.</h2>
        <p className="lead">
          Somebody wants a card that you would have left at home? They write to you before the show,
          and you bring it along. Or it is on their want list, and they hear from us when you list
          it.
        </p>
      </Full>
      <Pair>
        <div className="words">
          <h2>Find the card before you walk the floor.</h2>
          <p className="lead">
            Search the cards that sellers have put online, and see which booth has yours. Looking is
            free and needs no account.
          </p>
          <More href="/for-buyers">More for buyers</More>
        </div>
        <Picture name="field" sizes="92vw" wide="46vw" />
      </Pair>
      <Loud
        lines={[
          'Free to browse and buy.',
          limit === undefined ? 'No fee at your booth.' : 'Free to start selling.',
        ]}
      >
        <p className="lead">
          {limit !== undefined && `Show ${limit} cards for free. `}
          When a buyer pays you at your booth, we take no fee.
        </p>
        <More href="/pricing">{isOpen ? 'See the prices' : 'See the planned prices'}</More>
      </Loud>
      <End
        title="Every booth, every card."
        text={
          isOpen
            ? 'One account to buy and to sell. You need an email address and a US phone number.'
            : `Leave your email, and we write to you when ${appName} opens.`
        }
        picture="end-sellers"
      >
        {isOpen ? (
          <MainLink href="/sign-up">Sign up</MainLink>
        ) : (
          <MainLink href="/waitlist">Join the waitlist</MainLink>
        )}
      </End>
    </Site>
  );
}

function Shows({ shows }: { shows: readonly Show[] }) {
  const when = shows.some(({ isOn }) => isOn) ? 'On now' : 'Next show';
  return (
    <section className="part">
      <div className="in">
        <h2 className="sr">{when}</h2>
        {shows.map(({ id, name, city, region, days }) => (
          <a key={id} className="next-show" href={`/cards?showId=${id}`}>
            <span className="muted">{when}</span>
            <span>
              <b>{name}</b>
              <br />
              {city}, {region} · {showDays(days).replaceAll(/ (?=\d)/g, '\u00a0')}
            </span>
            <span className="go">Open its cards</span>
          </a>
        ))}
      </div>
    </section>
  );
}

/** Where the card is. In the app somebody has chosen a show. Here two can be on, so a table alone says too little. */
function whereText(listing: Listing, now: number, hasPayments: boolean): string {
  const text = placeText(listing, now, hasPayments);
  const [booth] = listing.booths;
  if (!booth || booth.tableNumber === null) return text;
  const [first, ...rest] = text.split(' · ');
  const isTable = first === tableText(booth.tableNumber);
  return isTable ? [first, booth.show.name, ...rest].join(' · ') : text;
}

const stillOf = (listing: Listing) => ({ photo: listing.photo, number: numberOf(listing) });

/** As in the app, without the heart: that one needs to know who somebody is. */
function Tile({
  listing,
  now,
  hasPayments,
}: {
  listing: Listing;
  now: number;
  hasPayments: boolean;
}) {
  const { line1, line2, line3 } = cardName(listing);
  return (
    <li className="tile">
      <a href={`/items/${listing.id}`}>
        <div className="photo">
          <Still {...stillOf(listing)} />
        </div>
        <div className="body">
          <CardBadges of={listing} />
          <h3 className="name">{line1}</h3>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
          <Price price={listing.price} />
          <p className="where">{whereText(listing, now, hasPayments)}</p>
        </div>
      </a>
    </li>
  );
}
