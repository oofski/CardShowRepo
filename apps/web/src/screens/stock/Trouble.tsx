'use client';
import { type ReactNode, useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { dropItem } from '../../offline/copy.ts';
import {
  type AddEntry,
  again,
  type Entry,
  type PhotoEntry,
  type SaleEntry,
} from '../../offline/entries.ts';
import { addAgain, changeEntry, holdBack, tryAgain, useWaiting } from '../../offline/waiting.ts';
import { ask, choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useMe } from '../../person.tsx';
import { go } from '../../router.tsx';
import { run } from '../../run.ts';
import { cardName } from '../../text/card-name.ts';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { ChangeSheet, tooLate } from './ChangeSheet.tsx';
import { asText, problemText } from './entry-text.ts';
import { PickCard } from './PickCard.tsx';
import type { Line } from './stock.ts';

interface TroubleProps<E extends Entry = Entry> {
  entry: E;
  /** The person has said how it goes on. */
  onDone?: (() => void) | undefined;
}

/** What only the person can answer about something that this phone wanted to send, and the ways to go on. */
export function Trouble({ entry, onDone }: TroubleProps) {
  if (entry.kind === 'sale' && entry.heldFor) return <Held entry={entry} onDone={onDone} />;
  if (entry.kind === 'add' && entry.state === 'draft') {
    return <Box entry={entry} onDone={onDone} />;
  }
  if (entry.state !== 'stuck') return null;
  if (entry.kind === 'sale') return <SaleTrouble entry={entry} onDone={onDone} />;
  if (entry.kind === 'add') return <AddTrouble entry={entry} onDone={onDone} />;
  return <PhotoTrouble entry={entry} onDone={onDone} />;
}

/** The question, its answers, and what is always possible. */
function Question({
  entry,
  text,
  isKnown = true,
  onDone,
  children,
}: TroubleProps & { text: ReactNode; isKnown?: boolean; children?: ReactNode }) {
  return (
    <div className="stack tight">
      <p role="status">{text}</p>
      <div className="answers">
        {children}
        {!isKnown && <Button onTap={() => tryAgain(entry.id)}>Try again</Button>}
        <Button icon="copy" onTap={() => copyText(asText(entry))}>
          Copy as text
        </Button>
        <Delete entry={entry} onDone={onDone} />
      </div>
    </div>
  );
}

async function copyText(text: string): Promise<void> {
  const ok = [{ value: 'ok', label: 'All right' }] as const;
  await navigator.clipboard.writeText(text).then(
    () => choose({ title: 'Copied', text, options: ok }),
    // Not every browser lets a page do it. Then a finger can mark the words.
    () => choose({ title: 'Mark this text to copy it', text, options: ok }),
  );
}

const WHAT = { sale: 'this sale', add: 'this card', photo: 'this photo' };

/** Nothing goes away without a question, because nobody else knows of it. */
export function Delete({ entry, onDone }: TroubleProps) {
  const waiting = useWaiting();
  const parts = waiting.filter(
    (one) => one.kind !== 'add' && 'addId' in one.item && one.item.addId === entry.id,
  );
  const [sale, photos] = ['sale', 'photo'].map((kind) => parts.some((one) => one.kind === kind));
  const together = sale
    ? photos
      ? 'Its sale and its photos go'
      : 'Its sale goes'
    : 'Its photos go';
  async function remove() {
    const title = entry.isUnclear
      ? 'It may have been saved. Look in your inventory first. Delete it here?'
      : `Delete ${WHAT[entry.kind]} from the phone? It has not been sent.`;
    const release = holdBack(entry.id);
    const isSure = await ask({
      title,
      ...(parts.length > 0 && { text: `${together} with it.` }),
      yes: 'Delete it',
      no: 'Keep it',
      careful: true,
    });
    const isDeleted = isSure && (await changeEntry(entry.id, 'delete'));
    release();
    if (isDeleted) onDone?.();
    else if (isSure) await tooLate();
  }
  return (
    <Button icon="trash" onTap={remove}>
      Delete
    </Button>
  );
}

/** Somebody else had the card on hold, and nobody has told them. */
function Held({ entry, onDone }: TroubleProps<SaleEntry>) {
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

function SaleTrouble({ entry, onDone }: TroubleProps<SaleEntry>) {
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

function AddTrouble({ entry, onDone }: TroubleProps<AddEntry>) {
  const { code, details = [] } = entry.problem ?? {};
  if (code === 'owner_only') {
    return (
      <Question
        entry={entry}
        onDone={onDone}
        text="Only the owner can save what a card cost. Save it without?"
      >
        <Button
          kind="main"
          onTap={() =>
            changeEntry(entry.id, () => {
              const { costCents: _costCents, ...body } = entry.body;
              return again({ ...entry, body });
            })
          }
        >
          Save it without
        </Button>
      </Question>
    );
  }
  const known = details.find((one) => one.known !== undefined)?.known;
  const id = (path: string) => details.find((one) => one.path === path)?.issue;
  const [cardId, sealedProductId] = [id('/cardId'), id('/sealedProductId')];
  if (code === 'catalog_conflict' && known !== undefined && (cardId ?? sealedProductId)) {
    return (
      <Question
        entry={entry}
        onDone={onDone}
        text={`The catalog has ${known} under this number. Is it that one?`}
      >
        <Button
          kind="main"
          onTap={() =>
            changeEntry(entry.id, () => {
              const { card: _card, sealedProduct: _box, ...body } = entry.body;
              const ids = cardId ? { cardId } : { sealedProductId };
              return again({ ...entry, title: known, body: { ...body, ...ids } });
            })
          }
        >
          Yes, that one
        </Button>
        <Change entry={entry} label="No, change it" />
      </Question>
    );
  }
  return <Other entry={entry} onDone={onDone} />;
}

function PhotoTrouble({ entry, onDone }: TroubleProps<PhotoEntry>) {
  const { status = 0, code = '' } = entry.problem ?? {};
  const isLost = code === 'photo_missing' || code === 'not_uploaded' || code === 'invalid_request';
  if (!isLost && status > 0) return <Other entry={entry} onDone={onDone} />;
  return (
    <Question
      entry={entry}
      onDone={onDone}
      isKnown={code !== 'not_uploaded'}
      text="This photo did not work. Take it again."
    >
      {'itemId' in entry.item && (
        <Button kind="second" href={`/inventory/${entry.item.itemId}`}>
          Open the card
        </Button>
      )}
    </Question>
  );
}

/** Everything that has no question of its own. */
function Other({ entry, onDone }: TroubleProps) {
  const { problem } = entry;
  const isWrong = problem?.code === 'invalid_request';
  const text = isWrong
    ? 'Something is missing or wrong.'
    : problem && problemText(entry, problem).text;
  return (
    <Question entry={entry} onDone={onDone} isKnown={isWrong} text={text}>
      {entry.kind !== 'photo' && !entry.isUnclear && (
        <Change entry={entry} label="Change it" kind={isWrong ? 'main' : 'quiet'} />
      )}
    </Question>
  );
}

/** Opens what was typed. Afterwards it goes out again. */
export function Change({
  entry,
  label,
  kind = 'quiet',
}: {
  entry: AddEntry | SaleEntry;
  label: string;
  kind?: 'main' | 'quiet';
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button kind={kind} onTap={() => setOpen(true)}>
        {label}
      </Button>
      <ChangeSheet entry={entry} isOpen={isOpen} onClose={() => setOpen(false)} />
    </>
  );
}

/** A box that was scanned without a connection. Only the API knows its barcode, and the person has the last word. */
function Box({ entry, onDone }: TroubleProps<AddEntry>) {
  const scan = useSend('POST /v1/scan/upc');
  const [found, setFound] = useState<{ id: string; name: string } | 'nothing'>();
  async function look() {
    const { answer } = await scan.send({
      body: { sellerId: entry.sellerId, code: entry.upc ?? '' },
    });
    if (answer === undefined) return;
    const { product: sealedProduct } = answer;
    setFound(
      sealedProduct === null
        ? 'nothing'
        : { id: sealedProduct.id, name: cardName({ sealedProduct }).spoken },
    );
  }
  if (found === undefined) {
    return (
      <Question entry={entry} onDone={onDone} text="Which box is it? We look for its barcode.">
        <Button kind="main" needsConnection isBusy={scan.isSending} onTap={look}>
          Look for it
        </Button>
        <Refused by={scan} onAgain={look} />
      </Question>
    );
  }
  if (found === 'nothing') {
    return (
      <Question
        entry={entry}
        onDone={onDone}
        text="Nobody has added this box yet. Write what it is, and it is saved."
      >
        <Change entry={entry} label="Write what it is" kind="main" />
      </Question>
    );
  }
  return (
    <Question entry={entry} onDone={onDone} text={`Is it this one? ${found.name}`}>
      <Button
        kind="main"
        onTap={() =>
          changeEntry(entry.id, () =>
            again({
              ...entry,
              title: found.name,
              body: { ...entry.body, sealedProductId: found.id },
            }),
          )
        }
      >
        Yes, that one
      </Button>
      <Change entry={entry} label="No, another one" />
    </Question>
  );
}
