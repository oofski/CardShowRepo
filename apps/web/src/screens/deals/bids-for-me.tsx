'use client';
import './deals.css';

import { useState } from 'react';

import { ABOUT_SALES } from '../../api/about-items.ts';
import type { BidForSeller } from '../../api/schema.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { WorkingFor } from '../../parts/WorkingFor.tsx';
import { usePayments, useShop } from '../../person.tsx';
import { go, Link } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { copyProblem } from '../../text/states.ts';
import { useIsHere } from '../../here.ts';
import { PaymentsOff } from './PaymentsOff.tsx';

export default function BidsForMe() {
  const payments = usePayments();
  const sellerId = useShop()?.sellerId;
  return payments && sellerId !== undefined ? <Bids sellerId={sellerId} /> : <PaymentsOff />;
}

type Copy = BidForSeller['items'][number];

/** What tells one copy from the next one. */
const copyName = ({ certNumber, serial, priceCents }: Copy): string =>
  [
    certNumber && `No. ${certNumber}`,
    serial,
    priceCents === null ? 'no price' : `you ask ${money(priceCents)}`,
  ]
    .filter(Boolean)
    .join(' · ');

function Bids({ sellerId }: { sellerId: string }) {
  const bids = useList('GET /v1/seller/bids', { query: { sellerId } });
  const accept = useSend('POST /v1/bids/{bidId}/accept', {
    refresh: [...ABOUT_SALES, 'GET /v1/items'],
  });

  const [tapped, setTapped] = useState<BidForSeller>();
  const isHere = useIsHere();

  async function sell(bid: BidForSeller) {
    const copies = bid.items.filter(({ refusal }) => refusal === null);
    const itemId =
      copies.length > 1
        ? await choose({
            title: 'Which one do you sell?',
            options: copies.map((copy) => ({ value: copy.id, label: copyName(copy) })),
          })
        : copies[0]?.id;
    if (itemId === undefined) return;
    const amount = money(bid.amountCents);
    const isSure = await ask({
      title: `Sell for ${amount}?`,
      text:
        'You see who it is, and the card is theirs once it is paid. You pay for shipping. If you do not sell it to ' +
        'them, it counts against you. When that happens too often, you cannot take bids for a while.',
      yes: `Sell for ${amount}`,
      no: 'Not now',
    });
    if (!isSure) return;
    setTapped(bid);
    const { answer } = await accept.send({ path: { bidId: bid.id }, body: { itemId } });
    if (answer !== undefined && isHere.current) {
      go(answer.sale ? `/deals/sales/${answer.sale.id}` : `/deals/offers/${answer.id}`);
    }
  }
  return (
    <Frame title="Bids for my cards" back="/inventory">
      <div className="stack narrow">
        <WorkingFor />
        <Loaded by={bids}>
          {(pages) => {
            const all = withRefused(
              pages.flatMap((page) => page.bids),
              accept.error && tapped,
            );
            if (all.length === 0) {
              return <Empty text="Nobody has bid for a card that you have." />;
            }
            return (
              <>
                {all.map((bid) => (
                  <section className="panel stack tight" key={bid.id}>
                    <h2>{bid.title}</h2>
                    <p className="price">{money(bid.amountCents)}</p>
                    <p className="muted">
                      {bid.bidder === null
                        ? 'Anonymous'
                        : `${bid.bidder.displayName} @${bid.bidder.handle}`}
                    </p>
                    {bid.youGetCents !== null && (
                      <p>You get {money(bid.youGetCents)} after fees, before the postage.</p>
                    )}
                    <Refusals items={bid.items} />
                    {bid.id === tapped?.id && <Refused by={accept} />}
                    {bid.items.some(({ refusal }) => refusal === null) && (
                      <Button
                        kind="second"
                        isBusy={accept.isSending && bid.id === tapped?.id}
                        isDisabled={accept.isSending && bid.id !== tapped?.id}
                        onTap={() => sell(bid)}
                        needsConnection
                      >
                        Sell for {money(bid.amountCents)}
                      </Button>
                    )}
                  </section>
                ))}
              </>
            );
          }}
        </Loaded>
        <More list={bids} />
      </div>
    </Frame>
  );
}

/** One that is over by now stays at its place, without a button, as long as the page says why it was refused. */
function withRefused(
  bids: readonly BidForSeller[],
  refused: BidForSeller | undefined,
): readonly BidForSeller[] {
  if (refused === undefined || bids.some(({ id }) => id === refused.id)) return bids;
  const place = bids.findIndex(({ amountCents }) => amountCents < refused.amountCents);
  return bids.toSpliced(place === -1 ? bids.length : place, 0, { ...refused, items: [] });
}

/** Why some of the copies cannot go to this bid, each with the way to change that. */
function Refusals({ items }: { items: readonly Copy[] }) {
  return items.map(
    (copy) =>
      copy.refusal !== null && (
        <p key={copy.id}>
          <Link href={`/inventory/${copy.id}`}>{copyName(copy)}</Link>
          <span className="muted"> {copyProblem(copy.refusal)}</span>
        </p>
      ),
  );
}
