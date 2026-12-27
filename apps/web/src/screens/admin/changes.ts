/** Two colleagues can have the same form open. What each of them has typed stays, and they see what the other has saved. */

export const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

/** What somebody has changed in a form. `before`: what it began with. */
export function changesOf<T extends object>(draft: T, before: T): Partial<T> {
  const names = Object.keys(before) as (keyof T)[]; // Object.keys() does not know the type of its own object
  const changed = names.filter((name) => differs(draft[name], before[name]));
  return Object.fromEntries(changed.map((name) => [name, draft[name]])) as Partial<T>;
}

/** Whether a colleague has saved something since the form was opened, and it is not what stands in the form. */
export const isSavedElsewhere = <T>(
  name: keyof T,
  { before, draft, present }: Record<'before' | 'draft' | 'present', T>,
): boolean => differs(present[name], before[name]) && differs(present[name], draft[name]);
