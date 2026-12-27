'use client';
import { useState } from 'react';

import { useSend } from '../../api/use-send.ts';
import { type AddEntry, again } from '../../offline/entries.ts';
import { changeEntry } from '../../offline/waiting.ts';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { cardName } from '../../text/card-name.ts';
import { Change, Other, Question, type TroubleProps } from './Question.tsx';

/** The API has refused a new card. */
export function AddTrouble({ entry, onDone }: TroubleProps<AddEntry>) {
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

/** A box that was scanned without a connection. Only the API knows its barcode, and the person has the last word. */
export function Box({ entry, onDone }: TroubleProps<AddEntry>) {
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
