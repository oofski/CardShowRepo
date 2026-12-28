'use client';
import { useState } from 'react';

import { now } from '../../api/clock.ts';
import type { SaleDetail } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Switch } from '../../parts/Choice.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useMe } from '../../person.tsx';
import { run } from '../../run.ts';
import { money } from '../../text/money.ts';
import { moneyText } from '../../text/states.ts';
import { timeText } from '../../text/times.ts';

type Line = [name: string, value: string];

/** What was paid, and by whom. Every amount is one of the API. */
export function SaleFacts({ sale }: { sale: SaleDetail }) {
  const { you, channel, state, fees, soldAt, show, soldBy } = sale;
  const { priceCents, shippingCents, chargedCents } = sale;
  const me = useMe();
  const isBuyer = you === 'buyer';
  const isOnline = channel === 'online';
  /** Then nobody gets anything, and nobody reads who has bought it. */
  const isOver = state === 'cancelled' || state === 'refunded';
  const lines: Line[] = [['Price', money(priceCents)]];
  if (isOnline && shippingCents > 0) {
    lines.push(['Shipping', money(shippingCents)]);
    lines.push(['In all', money(chargedCents)]);
  }
  if (isOnline && fees !== null && !isOver) {
    lines.push(['Card payment', money(-fees.processingCents)]);
    if (fees.appFeeCents > 0) lines.push(['Our fee', money(-fees.appFeeCents)]);
    lines.push(['You get', money(fees.sellerCents)]);
  }
  if (soldAt !== null) lines.push([isBuyer ? 'Bought' : 'Sold', timeText(soldAt, now())]);
  if (show !== null) lines.push(['At', show.name]);
  if (soldBy !== null && soldBy.handle !== me?.handle) lines.push(['Sold by', soldBy.displayName]);
  return (
    <section className="panel stack">
      <dl className="facts">
        {lines.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="muted">{moneyText(sale)}</p>
      {isBuyer && isOnline && !isOver && <ShowName sale={sale} />}
      {/* The fees are only for the owner of this shop, and so is what a card has cost. */}
      {!isOnline && fees !== null && (
        <Button href={`/inventory/${sale.item.id}`}>Add what it cost</Button>
      )}
    </section>
  );
}

/** Whether everybody reads who has bought it. */
function ShowName({ sale: { id, isAnonymous } }: { sale: SaleDetail }) {
  const change = useSend('PATCH /v1/sales/{saleId}', {
    refresh: ['GET /v1/sales/{saleId}', 'GET /v1/feed'],
  });
  const [wanted, setWanted] = useState<boolean>();
  const [wasShown, setWasShown] = useState(!isAnonymous);
  const isShown = wanted ?? !isAnonymous;

  async function show(isOn: boolean) {
    setWanted(isOn);
    if (isOn) setWasShown(true);
    const { error } = await change.send({ path: { saleId: id }, body: { isAnonymous: !isOn } });
    if (error !== undefined) setWanted(undefined);
  }
  return (
    <div className="stack tight">
      <Switch
        label="Show my name on this sale"
        hint={
          'Everyone will see that you bought this card and what you paid. ' +
          'People may also recognise your rating and other bids of yours.'
        }
        isOn={isShown}
        onChange={(isOn) => run(() => show(isOn))}
      />
      {!isShown && (
        <p className="muted">
          {wasShown && 'Someone may have seen it before. '}
          If you sell the same slab here later, people can see that it was you.
        </p>
      )}
      <Refused by={change} />
    </div>
  );
}
