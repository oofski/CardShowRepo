'use client';
import { useState } from 'react';

import { now } from '../../api/clock.ts';
import type { Bid } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import { toast } from '../../parts/toast.tsx';
import { usePayments } from '../../person.tsx';
import { money } from '../../text/money.ts';
import { bidState } from '../../text/states.ts';
import { BidSheet } from './BidSheet.tsx';

/** What somebody bids for. */
export function aboutOf({ cardId, sealedProductId, slab }: Bid) {
  if (cardId !== null && slab !== null) return { cardId, slab };
  return sealedProductId === null ? undefined : { sealedProductId };
}

/** Bids have no page of their own. Without any there is no word about them. */
export function MyBids() {
  const bids = useAnswer('GET /v1/bids', { query: { tab: 'open', limit: 100 } });
  const [open, setOpen] = useState<Bid>();
  const [changed, setChanged] = useState<Bid>();
  const about = changed && aboutOf(changed);
  // Not while somebody is changing the last one, which can end meanwhile.
  if (!bids.data?.bids.length && changed === undefined) return null;
  return (
    <section className="stack tight">
      <h2>Your bids</h2>
      <ul className="rows">
        {bids.data?.bids.map((bid) => (
          <CardRow key={bid.id} item={bid.title} onTap={() => setOpen(bid)}>
            <span>
              {money(bid.amountCents)}
              {bid.isAnonymous && ', without your name'}
            </span>
            <span className="muted">
              <TimeLeft until={bid.expiresAt} onEnd={bids.reload} />
            </span>
          </CardRow>
        ))}
      </ul>
      <Sheet title="Your bid" isOpen={open !== undefined} onClose={() => setOpen(undefined)}>
        {open && (
          <OneBid
            bid={open}
            onChange={() => {
              setOpen(undefined);
              setChanged(open);
            }}
            onDone={() => setOpen(undefined)}
          />
        )}
      </Sheet>
      {changed && about && (
        <BidSheet about={about} replaces={changed} isOpen onClose={() => setChanged(undefined)} />
      )}
    </section>
  );
}

function OneBid({ bid, onChange, onDone }: { bid: Bid; onChange: () => void; onDone: () => void }) {
  const payments = usePayments();
  const takeBack = useSend('POST /v1/bids/{bidId}/withdraw', { refresh: ['GET /v1/bids'] });
  const { text, next } = bidState(bid, now());

  async function send() {
    const { answer } = await takeBack.send({ path: { bidId: bid.id } });
    if (answer === undefined) return;
    toast('Your bid is taken back.');
    onDone();
  }
  return (
    <div className="stack">
      <p>
        <b>{bid.title}</b>
      </p>
      <p className="price">{money(bid.amountCents)}</p>
      <p>
        {text} {next}
      </p>
      <Refused by={takeBack} onAgain={send} />
      <Button kind="main" isBusy={takeBack.isSending} onTap={send} needsConnection>
        Take it back
      </Button>
      {payments && aboutOf(bid) && (
        <Button kind="second" onTap={onChange}>
          Change it
        </Button>
      )}
    </div>
  );
}
