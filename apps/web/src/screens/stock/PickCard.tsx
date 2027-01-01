'use client';
import { useState } from 'react';

import { now } from '../../api/clock.ts';
import { useCopy } from '../../offline/copy.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { SearchField } from '../../parts/SearchField.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { type Line, linesOf, search } from './stock.ts';

/** Nobody looks through more than that instead of typing another word. */
const MOST = 20;

interface PickCardProps {
  sellerId: string;
  isOpen: boolean;
  onClose: () => void;
  onPick: (line: Line) => void;
}

/** One of the own cards that are not sold, also without a connection. */
export function PickCard({ isOpen, onClose, ...props }: PickCardProps) {
  return (
    <Sheet title="Which card was it?" isOpen={isOpen} onClose={onClose}>
      <Cards {...props} />
    </Sheet>
  );
}

function Cards({ sellerId, onPick }: Pick<PickCardProps, 'sellerId' | 'onPick'>) {
  const copy = useCopy();
  const waiting = useWaiting();
  const [words, setWords] = useState('');
  const lines = linesOf(copy, waiting, sellerId, now()).filter(({ sale }) => sale === undefined);
  const found = search(lines, words);
  return (
    <>
      <SearchField
        label="Search your cards"
        placeholder="Player, set, number"
        value=""
        onSearch={setWords}
        onText={setWords}
      />
      {found.length === 0 && <p role="status">No card fits. Try fewer words.</p>}
      <ul className="rows">
        {found.slice(0, MOST).map((line) => (
          <CardRow
            key={line.id}
            item={line.name}
            photo={line.photo}
            cut={line.cut}
            hasBadges
            onTap={() => onPick(line)}
          />
        ))}
      </ul>
      {found.length > MOST && <p className="muted">There are more. Type another word.</p>}
    </>
  );
}
