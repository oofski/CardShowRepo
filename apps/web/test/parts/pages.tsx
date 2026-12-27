import { useState } from 'react';

import { Button, IconButton } from '../../src/parts/Button.tsx';
import { CardBadges } from '../../src/parts/Badge.tsx';
import { CardRow } from '../../src/parts/CardRow.tsx';
import { CardTile } from '../../src/parts/CardTile.tsx';
import { Chips } from '../../src/parts/Chips.tsx';
import { Choice } from '../../src/parts/Choice.tsx';
import { Field, MoneyField, Select } from '../../src/parts/Field.tsx';
import { Frame, PersonIcons } from '../../src/parts/Frame.tsx';
import { Heart } from '../../src/parts/Heart.tsx';
import { Icon } from '../../src/parts/icons.tsx';
import { Note } from '../../src/parts/Note.tsx';
import { PersonLine } from '../../src/parts/PersonLine.tsx';
import { Photos } from '../../src/parts/Photos.tsx';
import { Price } from '../../src/parts/Price.tsx';
import { SearchField } from '../../src/parts/SearchField.tsx';
import { cardName } from '../../src/text/card-name.ts';
import { listings, photo } from './examples.ts';

// The three pages that the founder has seen as pictures, made of the parts.

export function CardsPage() {
  return (
    <Frame
      title="All cards"
      top={
        <SearchField
          label="Search cards"
          placeholder="Player, set or number"
          value=""
          onSearch={() => {}}
        />
      }
      icons={<PersonIcons />}
      under={
        <Chips
          label="Filters"
          chips={[
            { label: 'Filters', icon: 'sliders' },
            { label: 'At the show', isOn: true },
            { label: 'Graded', isOn: false },
            { label: 'Rookies', isOn: false },
            { label: 'Autographs', isOn: false },
          ]}
        />
      }
    >
      <div className="stack tight">
        <div className="line">
          <p role="status">
            <b>1,000+ cards</b> <span className="muted">in Dallas</span>
          </p>
          <Select
            label="Sort"
            isBare
            value="recommended"
            onValue={() => {}}
            options={[
              { value: 'recommended', label: 'Recommended' },
              { value: 'newest', label: 'Newest' },
            ]}
          />
        </div>
        <ul className="grid">
          {listings.map((listing) => (
            <CardTile key={listing.id} listing={listing} />
          ))}
        </ul>
      </div>
    </Frame>
  );
}

export function CardPage() {
  const [listing] = listings;
  if (listing === undefined) return null;
  const { line1, line2, line3, spoken } = cardName(listing);
  return (
    <Frame
      title={line1}
      isTitleHidden
      back="/cards"
      icons={
        <>
          <Heart target={{ itemId: listing.id }} name={spoken} isInTop />
          <IconButton icon="more" label="More" onTap={() => {}} />
        </>
      }
      bar={
        <>
          <Button kind="main">Make offer</Button>
          <IconButton icon="message" label="Message the seller" onTap={() => {}} />
        </>
      }
    >
      <div className="stack">
        <Photos
          name={spoken}
          photos={[
            { kind: 'front', large: listing.photo?.large ?? '' },
            { kind: 'back', large: photo('#cbd5e1', '#dbe4f5', 'MARCUS VALE') },
          ]}
        />
        <section>
          <CardBadges of={listing} />
          <h2 className="page-name">{line1}</h2>
          <p className="muted">
            {line2} · {line3}
          </p>
          <Price price={listing.price} isLarge />
        </section>
        <section className="panel">
          <p className="place">
            <Icon name="pin" />
            <span>
              <b>Table 214</b>
              <span className="muted">Dallas Card Show, until Mon, Dec 28</span>
            </span>
          </p>
        </section>
        <section className="panel">
          <PersonLine person={listing.seller} href="/sellers/northside_cards">
            <Button href="/sellers/northside_cards">See all cards</Button>
          </PersonLine>
        </section>
        <section className="panel">
          <h2>Details</h2>
          <dl className="facts">
            <div>
              <dt>Grade</dt>
              <dd>PSA 10</dd>
            </div>
            <div>
              <dt>Number of the slab</dt>
              <dd>12345678</dd>
            </div>
          </dl>
        </section>
      </div>
    </Frame>
  );
}

export function SellPage() {
  const [listing] = listings;
  const [price, setPrice] = useState<number | null | undefined>(42_000);
  const [cost, setCost] = useState<number | null | undefined>(30_000);
  const [serial, setSerial] = useState('');
  const [seen, setSeen] = useState('live');
  if (listing === undefined) return null;
  return (
    <Frame
      title="New card"
      back="/sell"
      isFlow
      icons={<span className="muted">4 added today</span>}
      bar={
        <>
          <Button kind="main">Save and scan the next</Button>
          <Button kind="second">Save</Button>
        </>
      }
    >
      <div className="stack narrow">
        <Note kind="good" text="PSA 12345678 is saved, and only you can see it." />
        <section className="panel stack tight">
          <p className="legend">Is this your card?</p>
          <ul>
            <CardRow item={listing} photo={listing.photo?.thumbnail ?? null} />
          </ul>
          <div className="two">
            <Button>Not this one</Button>
            <Button>Photos (2)</Button>
          </div>
        </section>
        <Select
          label="Grade"
          value="10"
          onValue={() => {}}
          options={[
            { value: '10', label: 'PSA 10' },
            { value: '9', label: 'PSA 9' },
          ]}
        />
        <Field label="Serial number" value={serial} onValue={setSerial} hint="Such as 12/99" />
        <div className="two">
          <MoneyField
            label="Asking price"
            cents={price}
            onCents={setPrice}
            hint="Empty: buyers see “Ask me”"
          />
          <MoneyField label="Your cost" cents={cost} onCents={setCost} hint="Only you see this" />
        </div>
        <Choice
          legend="Who can see it?"
          value={seen}
          onValue={setSeen}
          options={[
            {
              value: 'live',
              label: 'Everyone, for sale now',
              hint: 'Table 214 at the Dallas Card Show',
            },
            {
              value: 'next_show',
              label: 'At my next show',
              hint: 'Everyone sees it, with your next table',
            },
            { value: 'teaser', label: 'Coming soon', hint: 'Everyone sees it, without a price' },
            { value: 'private', label: 'Only me', hint: 'You can change this at any time' },
          ]}
        />
        <p className="muted">At the table the buyer pays you directly. There is no fee.</p>
      </div>
    </Frame>
  );
}
