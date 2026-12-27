'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { Button } from '../../parts/Button.tsx';
import { Note } from '../../parts/Note.tsx';
import { usePayments } from '../../person.tsx';
import { SPORT_NAMES } from '../../text/card-name.ts';
import { warningLines } from './cells.ts';
import { takeFocus } from './is-here.ts';
import { hasShips, type List, namesWithAccents } from './list-file.ts';

export const cardsText = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'card' : 'cards'}`;

interface FoundListProps {
  found: Answer<'POST /v1/items/import'>;
  list: List;
  /** What somebody has said for the rows that do not name it. */
  sport: keyof typeof SPORT_NAMES | undefined;
}

/** What is in a list that can be added, and what somebody has to know before they do. */
export function FoundList({ found, list: { text, isGuessed }, sport }: FoundListProps) {
  const { imported, ignoredColumns, skippedRows, warnings } = found;
  const hasPayments = usePayments();
  const names = isGuessed ? namesWithAccents(text) : [];
  return (
    <>
      <section className="panel stack tight">
        <h2 ref={takeFocus} tabIndex={-1}>
          We found {cardsText(imported)}.
        </h2>
        <p>Nothing is added yet.</p>
        {sport && <p>Where your list does not name the sport, it is {SPORT_NAMES[sport]}.</p>}
        {ignoredColumns.length > 0 && <p>We did not use: {ignoredColumns.join(', ')}</p>}
        {skippedRows > 0 && (
          <p>
            We left out what stands above the names of the columns: {skippedRows}{' '}
            {skippedRows === 1 ? 'row' : 'rows'}.
          </p>
        )}
      </section>
      {!hasPayments && hasShips(text) && (
        <Note
          kind="warn"
          text="Cards with yes in the column Ships cannot be shown for sale while nobody can pay online. Write no, or leave the column out."
        />
      )}
      {names.length > 0 && (
        <Note
          kind="warn"
          text={`Are these names right? ${names.join(', ')}. If not, save your sheet as CSV UTF-8 and choose it again.`}
        />
      )}
      {warnings.length > 0 && <Doubts lines={warningLines(warnings)} />}
    </>
  );
}

const FIRST = 5;

/** What can be wrong. All of it is added the way it stands here. */
function Doubts({ lines }: { lines: string[] }) {
  const [isOpen, setOpen] = useState(false);
  const shown = isOpen ? lines : lines.slice(0, FIRST);
  return (
    <section className="panel stack tight">
      <h2>Please look at these again</h2>
      <ul className="cell-lines">
        {shown.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {lines.length > shown.length && (
        <Button onTap={() => setOpen(true)}>Show all {lines.length}</Button>
      )}
    </section>
  );
}
