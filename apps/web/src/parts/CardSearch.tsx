'use client';
import { useState } from 'react';

import type { Answer } from '../api/call.ts';
import { useAnswer } from '../api/use-answer.ts';
import { Button } from './Button.tsx';
import { CardRow } from './CardRow.tsx';
import { Loaded } from './Loaded.tsx';
import { SearchField } from './SearchField.tsx';

type Card = Answer<'GET /v1/cards'>['cards'][number];

interface CardSearchProps {
  onPick: (card: Card) => void;
  /** Opens the fields to type it in. Left out where a card has to be in the list. */
  onMissing?: () => void;
  /** What is known already, such as the words of a grader. */
  first?: string;
}

/** Finds a card in the catalog. */
export function CardSearch({ onPick, onMissing, first = '' }: CardSearchProps) {
  const [q, setQ] = useState(first);
  const found = useAnswer('GET /v1/cards', q === '' ? 'skip' : { query: { q, limit: 20 } });
  return (
    <div className="stack">
      <SearchField
        label="Search the list of cards"
        placeholder="Player, year, set, number"
        value={q}
        onSearch={setQ}
      />
      {q !== '' && (
        <Loaded by={found}>
          {({ cards }) =>
            cards.length === 0 ? (
              <p role="status">No card fits. Try whole words, or fewer words.</p>
            ) : (
              <ul className="rows">
                {cards.map((card) => (
                  <CardRow key={card.id} item={{ card }} onTap={() => onPick(card)} />
                ))}
              </ul>
            )
          }
        </Loaded>
      )}
      {onMissing && <Button onTap={onMissing}>It is not in the list</Button>}
    </div>
  );
}
