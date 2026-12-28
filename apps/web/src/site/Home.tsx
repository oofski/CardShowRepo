import type { Answer } from '../api/call.ts';
import { CardBadges } from '../parts/Badge.tsx';
import { Icon } from '../parts/icons.tsx';
import { Price } from '../parts/Price.tsx';
import { cardName } from '../text/card-name.ts';
import { placeText, tableText } from '../text/place.ts';
import { showDays } from '../text/times.ts';
import { End, EndSoon, Full, Hero, Loud, MainLink, More, Pair, Steps } from './parts.tsx';
import { Picture, Screen } from './Picture.tsx';
import { plansOf } from './plans.ts';
import { type Known, Site } from './Site.tsx';

type Listing = Answer<'GET /v1/listings'>['listings'][number];
type Show = Answer<'GET /v1/shows'>['shows'][number];

export function Home({
  known,
  listings,
  shows,
  now,
}: {
  known: Known;
  /** As pick.ts has chosen them. None: this part is missing. */
  listings: readonly Listing[];
  shows: readonly Show[];
  now: number;
}) {
  const { appName, isOpen, payments } = known;
  const limit = plansOf(known.plans)?.limit;
  const slab = <Picture name="slab" isFirst />;
  const later = isOpen
    ? payments === true
      ? ' Some cards also ship.'
      : ''
    : ' Paying online and shipping come later.';
  return (
    <Site known={known} here="/">
      {isOpen ? (
        <Hero picture={slab}>
          <h1 className="tagline">Every booth, every card.</h1>
          <p className="lead">
            Search the singles and sealed wax that sellers have put online, and see which booth has
            them.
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
          <h1 className="tagline">Every booth, every card.</h1>
          <p className="lead">
            A marketplace for sports card singles and sealed wax. It works at card shows and online.{' '}
            <b>Coming soon.</b>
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

      <Full picture={<Picture name="table" wide="100vw" />}>
        <h2>Your table, open beyond the show.</h2>
        <p className="lead">
          Put your cards online with your phone. You choose which ones buyers see, and when. They
          find them before the show opens and after it ends.
        </p>
        <More href="/for-sellers">More for sellers</More>
      </Full>
      <Pair isTurned>
        <div>
          <h2>How it works</h2>
          <Steps
            steps={[
              {
                title: 'The seller adds a card',
                text: 'Scan the slab or type it in. Add a photo and a price.',
              },
              {
                title: 'The buyer finds it',
                text: 'Search for a player, a set or a number. The card shows which booth has it.',
              },
              {
                title: 'They make a deal',
                text: `The buyer makes an offer in the app, walks over, and pays at the booth.${later}`,
              },
            ]}
          />
        </div>
        <Screen name="app-card" />
      </Pair>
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
      {isOpen ? (
        <End
          title="Put your first card online."
          text="One account to buy and to sell. You need an email address and a US phone number."
          picture="end-sellers"
        >
          <MainLink href="/sign-up">Sign up</MainLink>
        </End>
      ) : (
        <EndSoon appName={appName} href="/waitlist" picture="end-sellers" />
      )}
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
          <img src={listing.photo?.thumbnail} alt="" loading="lazy" decoding="async" />
        </div>
        <div className="body">
          <CardBadges of={listing} />
          <h3 className="name">{line1}</h3>
          <p className="set">{line2}</p>
          {line3 !== '' && <p className="kind">{line3}</p>}
          <Price price={listing.price} />
          <p className="where">
            <Icon name="pin" />
            {whereText(listing, now, hasPayments)}
          </p>
        </div>
      </a>
    </li>
  );
}
