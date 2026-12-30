'use client';
import { Badge, CardBadges } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Picture } from '../../parts/Picture.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import { cardName, numberOf } from '../../text/card-name.ts';
import type { Sellable } from './SoldForm.tsx';
import { isSeenThere, type Line } from './stock.ts';

const STATES = {
  live: 'For sale',
  next_show: 'Next show',
  teaser: 'Coming soon',
  private: 'Only my shop',
};

/** A card and its button. A tap on the rest opens its page. */
export function Row({ line, onSell }: { line: Line; onSell: (sold: Sellable) => void }) {
  const { ref, sellerId, name, photo, cut, priceCents, sale } = line;
  const title = typeof name === 'string' ? name : cardName(name).spoken;
  return (
    <CardRow
      item={name}
      photo={photo}
      cut={cut}
      hasBadges
      href={'itemId' in ref ? `/inventory/${ref.itemId}` : '/waiting'}
      end={
        sale === undefined && (
          <Button
            kind="second"
            onTap={() => onSell({ item: ref, sellerId, name, photo, cut, priceCents })}
          >
            Sold at booth<span className="sr"> {title}</span>
          </Button>
        )
      }
    >
      <State line={line} />
    </CardRow>
  );
}

/** What it costs and who sees it. Never what the seller has paid: they hold the phone towards the buyer. */
function State({ line: { item, priceCents, sale, isHeld } }: { line: Line }) {
  return (
    <span className={priceCents === null ? 'state' : 'state has-amount'}>
      <Price price={askingPrice(priceCents)} />
      {sale ? (
        <Badge kind="warn">{sale.state === 'stuck' ? 'Sold, needs you' : 'Sold, waiting'}</Badge>
      ) : item === undefined ? (
        <Badge>Not sent yet</Badge>
      ) : item.removal ? (
        <Badge kind="bad">Taken down by us</Badge>
      ) : isHeld ? (
        <Badge kind="warn">On hold</Badge>
      ) : (
        <span className="muted">
          {item.visibility === 'private' && isSeenThere(item)
            ? 'Shown in the collection'
            : STATES[item.visibility]}
        </span>
      )}
    </span>
  );
}

/** The same with a box to tick, as large as the line. */
export function ChooseRow({
  line,
  isOn,
  isDisabled,
  onChange,
}: {
  line: Line;
  isOn: boolean;
  isDisabled: boolean;
  onChange: (isOn: boolean) => void;
}) {
  const { name, photo, cut } = line;
  const { line1, line2, line3 } =
    typeof name === 'string' ? { line1: name, line2: '', line3: '' } : cardName(name);
  return (
    <li className="row">
      <label className="row-main choice choice-row">
        <input
          type="checkbox"
          checked={isOn}
          disabled={isDisabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <Picture
          className="row-photo"
          src={photo}
          cut={cut}
          number={typeof name === 'string' ? undefined : numberOf(name)}
        />
        <span className="row-text">
          {typeof name !== 'string' && <CardBadges of={name} />}
          <b>{line1}</b>
          {line2 !== '' && <span className="muted">{line2}</span>}
          {line3 !== '' && <span className="row-kind">{line3}</span>}
          <State line={line} />
        </span>
      </label>
    </li>
  );
}
