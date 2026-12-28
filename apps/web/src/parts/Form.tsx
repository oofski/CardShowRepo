'use client';
import { type ReactNode, useEffect, useRef } from 'react';

import { run } from '../run.ts';

const WRONG = '[aria-invalid="true"], [data-wrong="true"] input';

interface FormProps {
  onSend: () => unknown;
  /** Of useSend(). When a field is wrong, the first one gets the focus. */
  error?: unknown;
  /** For a button in the bar of the page: isSubmit="offer". */
  id?: string;
  children: ReactNode;
}

/** Fields that are sent together, also with the key "Go" of the phone. */
export function Form({ onSend, error, id, children }: FormProps) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error) form.current?.querySelector<HTMLElement>(WRONG)?.focus();
  }, [error]);
  return (
    <form
      ref={form}
      id={id}
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        run(onSend);
      }}
    >
      {children}
    </form>
  );
}
