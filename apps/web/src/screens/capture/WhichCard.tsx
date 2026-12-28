'use client';
import type { ReactNode } from 'react';

import type { ApiError } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import { type Item, useCopy } from '../../offline/copy.ts';
import type { Badged } from '../../parts/Badge.tsx';
import { Button } from '../../parts/Button.tsx';
import { CardFields } from '../../parts/CardFields.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { CardSearch } from '../../parts/CardSearch.tsx';
import { Note } from '../../parts/Note.tsx';
import { BoxFields } from '../stock/BoxFields.tsx';
import { lastCards, nameOfWhich } from './item-draft.ts';
import { conflictOf, type WhichState } from './use-which.ts';

const AS_IT_WAS = 'Leave it as it was';

interface WhichCardProps {
  state: WhichState;
  /** What the API has. Without it the card is new. */
  item?: Item | undefined;
  /** As it is typed now, for the name. */
  slab: Badged['slab'];
  isLocked?: boolean;
  /** The name that somebody else has given it meanwhile. */
  now?: string | undefined;
  /** Its photos, or a way to them. */
  children?: ReactNode;
}

/**
 * Which card it is: one of the catalog, the same as one of the last, or typed in. It has a search of its own, so it stands
 * outside of the form. WhichFields belongs into it.
 */
export function WhichCard({ state, item, slab, isLocked = false, now, children }: WhichCardProps) {
  const { mode, isKnown, open, choose, reset } = state;
  const { items } = useCopy();
  const which = isLocked ? undefined : state.which;
  if (!isLocked && (mode === 'card' || mode === 'box')) return null;
  const photo = item?.photos.find(({ thumbnail }) => thumbnail !== null)?.thumbnail ?? null;
  const name: Badged | string | undefined = which
    ? nameOfWhich(which, slab)
    : item && { ...item, slab: slab ?? null };
  if ((isLocked || mode === 'shown') && name !== undefined) {
    return (
      <section className="panel stack" aria-label="Which card">
        <h2 className="legend">{which ? 'Is this your card?' : 'Your card'}</h2>
        <ul>
          <CardRow item={name} {...(item && { photo })} hasBadges />
        </ul>
        {now !== undefined && <p className="now">Now: {now}</p>}
        {!isLocked && (
          <div className="two">
            <Button onTap={() => (which ? reset() : open(item?.sealedProduct ? 'box' : 'search'))}>
              {which ? 'Not this one' : 'It is another one'}
            </Button>
            {children}
          </div>
        )}
      </section>
    );
  }
  // Another shop of this person does not have the cards that only this one knows.
  const own = items.filter(({ sellerId }) => item === undefined || sellerId === item.sellerId);
  const [last, ...others] = lastCards(own, item?.id ?? '');
  return (
    <section className="panel stack" aria-label="Which card">
      <h2 className="legend">Which card is it?</h2>
      {last && (
        <>
          <ul>
            <CardRow item={{ card: last }} />
          </ul>
          <Button onTap={() => choose({ cardId: last.id, card: last })}>
            Same card as the last one
          </Button>
        </>
      )}
      <CardSearch
        onPick={(card) => choose({ cardId: card.id, card })}
        onMissing={() => open('card')}
      />
      {others.length > 0 && (
        <details>
          <summary>Your last cards</summary>
          <ul>
            {others.map((card) => (
              <CardRow
                key={card.id}
                item={{ card }}
                onTap={() => choose({ cardId: card.id, card })}
              />
            ))}
          </ul>
        </details>
      )}
      {isKnown && <Button onTap={reset}>{AS_IT_WAS}</Button>}
    </section>
  );
}

interface WhichFieldsProps {
  state: WhichState;
  /** Why the API did not take it. */
  error: ApiError | undefined;
  /** Somebody has tried to save it. */
  isTried: boolean;
}

/** The fields to type it in, and the question when the catalog has something else under this number. */
export function WhichFields({ state, error, isTried }: WhichFieldsProps) {
  const { mode, isKnown, card, box, onCard, onBox, open, choose, reset } = state;
  if (mode !== 'card' && mode !== 'box') return null;
  const conflict = conflictOf(error, state);
  const refused = problemsOf(error);
  // The browser says itself that a text is missing. A list has no such word.
  const problems = (name: string) => {
    const isEmpty =
      (name === 'sport' && (mode === 'card' ? card : box).sport === '') ||
      (name === 'boxType' && box.boxType === '');
    if (isTried && isEmpty) return 'Please choose one.';
    return refused(`/${mode === 'card' ? 'card' : 'sealedProduct'}/${name}`);
  };
  return (
    <section className="panel stack" aria-label="Which card">
      <h2 className="legend">{mode === 'card' ? 'Write what it is' : 'Which box is it?'}</h2>
      {conflict && (
        <Note
          kind="warn"
          text={`Under this number there is ${conflict.known}. Is it that one? If not, write below what is different, such as the variation.`}
          action={{ label: 'Yes, that one', onTap: () => choose(conflict.which) }}
        />
      )}
      {mode === 'card' ? (
        <CardFields value={card} onChange={onCard} problems={problems} />
      ) : (
        <BoxFields value={box} onChange={onBox} problems={problems} />
      )}
      {mode === 'card' && <Button onTap={() => open('search')}>Search the list</Button>}
      {isKnown && <Button onTap={reset}>{AS_IT_WAS}</Button>}
    </section>
  );
}
