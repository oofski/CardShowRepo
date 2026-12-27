'use client';
import { GRADES } from '@app/domain';
import { useEffect, useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { type AddBody, type AddEntry, again, type SaleEntry } from '../../offline/entries.ts';
import { changeEntry, holdBack } from '../../offline/waiting.ts';
import { choose } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardFields, EMPTY_CARD, toCard } from '../../parts/CardFields.tsx';
import { Field, MoneyField, Select } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { cardName } from '../../text/card-name.ts';
import { BoxFields, EMPTY_BOX, toBox } from './BoxFields.tsx';
import { errorOf } from './entry-text.ts';
import { nameOf } from './stock.ts';
import { type Place, Where } from './Where.tsx';

interface ChangeSheetProps<E> {
  entry: E;
  isOpen: boolean;
  onClose: () => void;
}

export const tooLate = (): Promise<unknown> =>
  choose({
    title: 'It is on its way already',
    text: 'It cannot be changed any more. We know in a moment whether it has arrived.',
    options: [{ value: 'ok', label: 'All right' }],
  });

/** Changes something that has not been sent yet. */
export function ChangeSheet({ entry, isOpen, onClose }: ChangeSheetProps<AddEntry | SaleEntry>) {
  return (
    <Sheet
      title={entry.kind === 'sale' ? 'Change the sale' : 'Change the card'}
      isOpen={isOpen}
      onClose={onClose}
    >
      <HoldBack id={entry.id} />
      {entry.kind === 'sale' ? (
        <SaleFields entry={entry} onDone={onClose} />
      ) : (
        <AddFields entry={entry} onDone={onClose} />
      )}
    </Sheet>
  );
}

/** Nothing goes out while somebody types what is right. */
function HoldBack({ id }: { id: string }) {
  useEffect(() => holdBack(id), [id]);
  return null;
}

function SaleFields({ entry, onDone }: { entry: SaleEntry; onDone: () => void }) {
  const [cents, setCents] = useState<number | null | undefined>(entry.body.priceCents);
  const { showId } = entry.body;
  const [place, setPlace] = useState<Place>({
    showId,
    ...(entry.showName !== undefined && { showName: entry.showName }),
  });
  async function save() {
    if (typeof cents !== 'number') return;
    const isSaved = await changeEntry(entry.id, (one) => {
      if (one.kind !== 'sale') return one;
      const { showName: _showName, ...rest } = again(one);
      return { ...rest, ...place, body: { ...one.body, priceCents: cents, showId: place.showId } };
    });
    onDone();
    if (!isSaved) await tooLate();
  }
  return (
    <Form onSend={save}>
      <p>{entry.title}</p>
      <MoneyField label="Sold for" isRequired cents={cents} onCents={setCents} />
      <Where value={place} onValue={setPlace} />
      <Button kind="main" isSubmit>
        Save
      </Button>
    </Form>
  );
}

/** { sport: 'golf' } as a whole draft, in which everything else is empty. */
const filled = <T extends object>(empty: T, known: object | undefined): T => ({
  ...empty,
  ...Object.fromEntries(
    Object.entries(known ?? {}).filter(([, value]) => value !== null && value !== undefined),
  ),
});

function AddFields({ entry, onDone }: { entry: AddEntry; onDone: () => void }) {
  const { upc, problem } = entry;
  const { cardId, sealedProductId, ...body } = entry.body;
  const refused = problemsOf(problem && errorOf(entry, problem));
  // What we know by its id is not typed in, unless the API does not know that id.
  const isTyped = (typed: object | undefined, id: string | undefined, path: string) =>
    typed !== undefined || (id !== undefined && refused(path) !== undefined);
  const isNewBox = upc !== undefined && sealedProductId === undefined;
  const [cents, setCents] = useState<number | null | undefined>(body.priceCents ?? null);
  const [slab, setSlab] = useState(body.slab ?? undefined);
  const [card, setCard] = useState(
    isTyped(body.card, cardId, '/cardId') ? filled(EMPTY_CARD, body.card) : undefined,
  );
  const [box, setBox] = useState(
    isNewBox || isTyped(body.sealedProduct, sealedProductId, '/sealedProductId')
      ? filled(EMPTY_BOX, body.sealedProduct)
      : undefined,
  );
  const [isMissing, setMissing] = useState(false);

  async function save() {
    if (cents === undefined) return;
    const next: AddBody = {
      ...body,
      priceCents: cents,
      ...(slab && { slab }),
      ...(card ? { card: toCard(card) } : cardId && { cardId }),
      ...(box ? { sealedProduct: toBox(box, upc) } : sealedProductId && { sealedProductId }),
    };
    if ((card && !next.card) || (box && !next.sealedProduct)) {
      setMissing(true);
      return;
    }
    const name = nameOf(next);
    const title = name ? cardName(name).spoken : entry.title;
    const isSaved = await changeEntry(entry.id, (one) =>
      one.kind === 'add' ? again({ ...one, title, body: next }) : one,
    );
    onDone();
    if (!isSaved) await tooLate();
  }

  /** The browser says itself that a text is missing. A list has no such word. */
  const problemsIn = (what: string, { sport, boxType }: { sport: string; boxType?: string }) => {
    const empty = [sport === '' && 'sport', boxType === '' && 'boxType'];
    return (name: string) =>
      isMissing && empty.includes(name) ? 'Please choose one.' : refused(`/${what}/${name}`);
  };

  return (
    <Form onSend={save} error={isMissing || problem}>
      {slab && (
        <>
          <Field
            label={`Number of the ${slab.grader} slab`}
            inputMode="numeric"
            value={slab.certNumber ?? ''}
            onValue={(certNumber) => setSlab({ ...slab, certNumber })}
            problem={refused('/slab/certNumber')}
          />
          <Select
            label="Grade"
            empty="Choose the grade"
            value={slab.grade ?? ''}
            onValue={(grade) => setSlab({ ...slab, grade })}
            options={GRADES[slab.grader].map((grade) => ({ value: grade, label: grade }))}
            problem={refused('/slab/grade')}
          />
        </>
      )}
      <MoneyField
        label="Asking price"
        hint="Empty: buyers see “Ask me”"
        cents={cents}
        onCents={setCents}
        problem={refused('/priceCents')}
      />
      {card && <CardFields value={card} onChange={setCard} problems={problemsIn('card', card)} />}
      {box && (
        <BoxFields value={box} onChange={setBox} problems={problemsIn('sealedProduct', box)} />
      )}
      <Button kind="main" isSubmit>
        Save
      </Button>
    </Form>
  );
}
