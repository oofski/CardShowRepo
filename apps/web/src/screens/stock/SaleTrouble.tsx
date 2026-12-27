'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { dropItem } from '../../offline/copy.ts';
import { again, type SaleEntry } from '../../offline/entries.ts';
import { addAgain, changeEntry } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { useMe } from '../../person.tsx';
import { go } from '../../router.tsx';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { problemText } from './entry-text.ts';
import { PickCard } from './PickCard.tsx';
import { Other, Question, type TroubleProps } from './Question.tsx';
import type { Line } from './stock.ts';

/** Somebody else had the card on hold, and nobody has told them. */
export function Held({ entry, onDone }: TroubleProps<SaleEntry>) {
  const { heldFor } = entry;
  if (!heldFor) return null;
  const { displayName, handle, threadId } = heldFor;
  async function end() {
    await changeEntry(entry.id, (one) => {
      const next = { ...one };
      if (next.kind === 'sale') delete next.heldFor;
      return next;
    });
    onDone?.();
  }
  return (
    <div className="stack tight">
      <p role="status">
        {displayName} had it on hold. <span className="muted">@{handle}</span>
      </p>
      <div className="answers">
        {threadId !== null && (
          <Button
            kind="main"
            onTap={async () => {
              await end();
              go(`/deals/messages/${threadId}`);
            }}
          >
            Write to {displayName}
          </Button>
        )}
        <Button onTap={end}>All right</Button>
      </div>
    </div>
  );
}

/** The API has refused a sale. */
export function SaleTrouble({ entry, onDone }: TroubleProps<SaleEntry>) {
  const code = entry.problem?.code;
  const isMember = useMe()?.sellers.some(({ sellerId }) => sellerId === entry.sellerId) ?? true;
  if (code === 'already_sold') return <SoldBefore entry={entry} onDone={onDone} />;
  if (entry.problem?.code === 'sold_online') {
    return (
      <Question entry={entry} onDone={onDone} text={problemText(entry, entry.problem).text}>
        <OtherCard entry={entry} label="No, wrong card" kind="main" onDone={onDone} />
        <Button
          kind="second"
          onTap={() =>
            changeEntry(entry.id, () =>
              again({ ...entry, body: { ...entry.body, cancelsOnlineSale: true } }),
            )
          }
        >
          Yes, sold at the table
        </Button>
      </Question>
    );
  }
  if (code === 'not_found' && !isMember) {
    const text = 'You do not work for this seller any more. Give this to the owner.';
    return <Question entry={entry} onDone={onDone} text={text} />;
  }
  if (code === 'not_found') {
    return (
      <Question
        entry={entry}
        onDone={onDone}
        text={
          entry.again
            ? 'This card was deleted. Add it again and save the sale?'
            : 'This card was deleted. Was it another one?'
        }
      >
        {entry.again && (
          <Button kind="main" onTap={() => addAgain(entry.id)}>
            Add it again
          </Button>
        )}
        <OtherCard entry={entry} label="It was another card" onDone={onDone} />
      </Question>
    );
  }
  return <Other entry={entry} onDone={onDone} />;
}

function SoldBefore({ entry, onDone }: TroubleProps<SaleEntry>) {
  const { details } = entry.problem ?? {};
  const saleId = details?.find(({ path }) => path === '/saleId')?.issue;
  const { data } = useAnswer('GET /v1/sales/{saleId}', saleId ? { path: { saleId } } : 'skip');
  const { priceCents, soldAt } = entry.body;
  const mine = `${money(priceCents)}${soldAt ? ` at ${timeText(soldAt)}` : ''}`;
  const by = data?.soldBy && ` by @${data.soldBy.handle}`;
  const at = data?.soldAt && ` at ${timeText(data.soldAt)}`;
  const text = data
    ? `Already sold${by ?? ''}${at ?? ''} for ${money(data.priceCents)}. You: ${mine}.`
    : `This card is sold already. You: ${mine}.`;
  return (
    <Question entry={entry} onDone={onDone} text={text}>
      <Button
        kind="main"
        onTap={async () => {
          await changeEntry(entry.id, 'delete');
          if ('itemId' in entry.item) await dropItem(entry.item.itemId);
          onDone?.();
        }}
      >
        It is the same sale
      </Button>
      <OtherCard entry={entry} label="It was another card" onDone={onDone} />
    </Question>
  );
}

/** The same sale of another card: a new entry, because the API knows this one by its id. */
function OtherCard({
  entry,
  label,
  kind = 'second',
  onDone,
}: TroubleProps<SaleEntry> & { label: string; kind?: 'main' | 'second' }) {
  const [isOpen, setOpen] = useState(false);
  async function pick({ ref, name }: Line) {
    setOpen(false);
    await changeEntry(entry.id, () => {
      const { offerId: _offerId, cancelsOnlineSale: _cancels, ...body } = entry.body;
      const { again: _again, ...rest } = again(entry);
      const title = typeof name === 'string' ? name : cardName(name).spoken;
      return { ...rest, id: crypto.randomUUID(), item: ref, title, body, isUnclear: false };
    });
    onDone?.();
  }
  return (
    <>
      <Button kind={kind} onTap={() => setOpen(true)}>
        {label}
      </Button>
      <PickCard
        sellerId={entry.sellerId}
        isOpen={isOpen}
        onClose={() => setOpen(false)}
        onPick={(line) => run(() => pick(line))}
      />
    </>
  );
}
