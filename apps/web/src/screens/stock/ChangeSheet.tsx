'use client';
import { GRADES } from '@app/domain';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { type AddBody, type AddEntry, again, type SaleEntry } from '../../offline/entries.ts';
import { changeEntry } from '../../offline/waiting.ts';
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
      {entry.kind === 'sale' ? (
        <SaleFields entry={entry} onDone={onClose} />
      ) : (
        <AddFields entry={entry} onDone={onClose} />
      )}
    </Sheet>
  );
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

/** Everything but the price that is missing in a body: { sport: 'golf' } becomes a whole draft. */
const filled = <T extends object>(empty: T, known: object | undefined): T => ({
  ...empty,
  ...Object.fromEntries(
    Object.entries(known ?? {}).filter(([, value]) => value !== null && value !== undefined),
  ),
});

function AddFields({ entry, onDone }: { entry: AddEntry; onDone: () => void }) {
  const { body, upc, problem } = entry;
  const [cents, setCents] = useState<number | null | undefined>(body.priceCents ?? null);
  const [slab, setSlab] = useState(body.slab ?? undefined);
  const [card, setCard] = useState(body.card && filled(EMPTY_CARD, body.card));
  const [box, setBox] = useState(
    body.sealedProduct !== undefined || upc !== undefined
      ? filled(EMPTY_BOX, body.sealedProduct)
      : undefined,
  );
  const [isMissing, setMissing] = useState(false);
  const refused = problemsOf(problem && errorOf(entry, problem));

  async function save() {
    if (cents === undefined) return;
    const next: AddBody = {
      ...body,
      priceCents: cents,
      ...(slab && { slab }),
      ...(card && { card: toCard(card) }),
      ...(box && { sealedProduct: toBox(box, upc) }),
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

  /** What the API has said about a field, or that it is empty. */
  const problemsIn = (what: 'card' | 'sealedProduct', values: object, optional: string[] = []) => {
    const all = Object.entries(values);
    return (name: string) => {
      const isEmpty = all.some(([field, value]) => field === name && value === '');
      const isWrong = isMissing && isEmpty && !optional.includes(name);
      return isWrong ? 'Please fill this in.' : refused(`/${what}/${name}`);
    };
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
      {card && (
        <CardFields
          value={card}
          onChange={setCard}
          problems={problemsIn('card', card, MAY_BE_EMPTY)}
        />
      )}
      {box && (
        <BoxFields value={box} onChange={setBox} problems={problemsIn('sealedProduct', box)} />
      )}
      <Button kind="main" isSubmit>
        Save
      </Button>
    </Form>
  );
}
const MAY_BE_EMPTY = ['cardNumber', 'parallel', 'insertName', 'variation', 'makerCode'];
