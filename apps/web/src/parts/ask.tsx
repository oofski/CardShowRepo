'use client';
import { useSyncExternalStore } from 'react';

import { Button } from './Button.tsx';
import { Sheet } from './Sheet.tsx';

interface Question<T extends string> {
  title: string;
  text?: string | undefined;
  /** The first is the main button. */
  options: readonly { value: T; label: string }[];
  /** None of them is more likely than the others, so none is the main button. */
  isEven?: boolean;
}

/** One after the other. The one in front is on the page. */
let questions: readonly { question: Question<string>; end: (value: string | undefined) => void }[] =
  [];
const listeners = new Set<() => void>();
function change(next: typeof questions): void {
  questions = next;
  for (const listener of listeners) listener();
}

/** Asks for one of a few things. undefined: the person has closed the question, so nothing happens. */
export function choose<T extends string>(question: Question<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    // Only one of these options can come back.
    const end = (value: string | undefined) => resolve(value as T | undefined);
    change([...questions, { question, end }]);
  });
}

/**
 * Asks before something happens that cannot be undone. `careful`: something is lost with it, so the main button is the
 * one that changes nothing.
 */
export async function ask({
  title,
  text,
  yes,
  no,
  careful = false,
}: {
  title: string;
  text?: string;
  yes: string;
  no: string;
  careful?: boolean;
}): Promise<boolean> {
  const options = [
    { value: 'yes', label: yes },
    { value: 'no', label: no },
  ];
  const answer = await choose({
    title,
    text,
    options: careful ? options.toReversed() : options,
  });
  return answer === 'yes';
}

const first = () => questions[0];

/** Shows the questions. It is on the page once. */
export function Questions() {
  const present = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    first,
    () => undefined,
  );
  const end = (value: string | undefined) => {
    change(questions.slice(1));
    present?.end(value);
  };
  return (
    <Sheet
      title={present?.question.title ?? ''}
      isOpen={present !== undefined}
      onClose={() => end(undefined)}
    >
      {present?.question.text && <p>{present.question.text}</p>}
      <div className="stack tight">
        {present?.question.options.map(({ value, label }, index) => (
          <Button
            key={value}
            kind={index === 0 && !present.question.isEven ? 'main' : 'second'}
            onTap={() => end(value)}
          >
            {label}
          </Button>
        ))}
      </div>
    </Sheet>
  );
}
