'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { dropItem } from '../../offline/copy.ts';
import { again, changed, type Entry, type SaleEntry } from '../../offline/entries.ts';
import { changeAnyway } from '../../offline/store.ts';
import { addAgain, changeEntry } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { go } from '../../router.tsx';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { problemText } from './entry-text.ts';
import { PickCard } from './PickCard.tsx';
import { Other, Question, type TroubleProps } from './Question.tsx';
import { SoldForm } from './SoldForm.tsx';
import type { Line } from './stock.ts';

/** Somebody else had the card on hold or had paid for it online, and nobody has told them. */
export function Held({ entry, onDone }: TroubleProps<SaleEntry>) {
  const { heldFor } = entry;
  if (!heldFor) return null;
  const { displayName, handle, threadId } = heldFor;
  const what = entry.body.cancelsOnlineSale
    ? 'had paid for it online, and gets all the money back.'
    : 'had it on hold.';
  async function end() {
    const seen = (one: Entry) => {
      const next = { ...one };
      if (next.kind === 'sale') delete next.heldFor;
      return next;
    };
    // On a full phone the next start says it once more, and that is all.
    await changeAnyway((all) => changed(all, entry.id, seen));
    onDone?.();
  }
  return (
    <div className="stack tight">
      <p role="status">
        {displayName} {what} <span className="muted">@{handle}</span>
      </p>
      <div className="row-buttons">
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
          // In this order: when the phone is switched off in between, the question comes once more.
          if ('itemId' in entry.item) await dropItem(entry.item.itemId);
          await changeEntry(entry.id, 'delete');
          onDone?.();
        }}
      >
        It is the same sale
      </Button>
      <OtherCard entry={entry} label="It was another card" onDone={onDone} />
    </Question>
  );
}

/** The same sale of another card, after the same question as before every sale. */
function OtherCard({
  entry,
  label,
  kind = 'second',
  onDone,
}: TroubleProps<SaleEntry> & { label: string; kind?: 'main' | 'second' }) {
  const [isPicking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Line>();
  const close = () => setPicked(undefined);
  return (
    <>
      <Button kind={kind} onTap={() => setPicking(true)}>
        {label}
      </Button>
      <PickCard
        sellerId={entry.sellerId}
        isOpen={isPicking}
        onClose={() => setPicking(false)}
        onPick={(line) => {
          setPicking(false);
          setPicked(line);
        }}
      />
      <Sheet title="Sold" isOpen={picked !== undefined} onClose={close}>
        {picked && (
          <SoldForm
            sold={{ ...picked, item: picked.ref }}
            instead={entry}
            onClose={close}
            onDone={(next) => {
              close();
              onDone?.(next);
            }}
          />
        )}
      </Sheet>
    </>
  );
}
