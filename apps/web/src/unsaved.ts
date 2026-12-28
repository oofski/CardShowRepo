import { useEffect } from 'react';

import { signedInId } from './auth/session.ts';

/**
 * What somebody has typed in a form and not saved, for when they come back to it. Only in the memory of this page and
 * never on the phone, because it can say what a card has cost. The page loads anew when the person changes.
 */
const forms = new Map<string, unknown>();
/** The page of an own card. */
export const formOf = (itemId: string) => `item ${itemId}`;
/** `form`: its name, and the id of what it is about. */
const keyOf = (form: string) => `${signedInId()} ${form}`;

// Whoever reads a form also writes it, and says which type it has.
export const readUnsaved = <T>(form: string): T | undefined =>
  forms.get(keyOf(form)) as T | undefined;

export function writeUnsaved(form: string, typed: unknown): void {
  if (typed === undefined) forms.delete(keyOf(form));
  else forms.set(keyOf(form), typed);
}

let choices = 0;
/** For what is no text in a field, such as the grade of a slab that was just scanned. `isMade`: it would be lost. */
export function useUnsavedChoice(isMade: boolean): void {
  useEffect(() => {
    if (!isMade) return;
    choices += 1;
    return () => {
      choices -= 1;
    };
  }, [isMade]);
}

/** The page must not load again by itself then. */
export const hasUnsaved = (): boolean => forms.size > 0 || choices > 0;
