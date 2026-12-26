/** Which copy of a card someone looks for. slab: of a grader and perhaps in one grade. */
export const WANT_COPIES = ['any', 'raw', 'slab'] as const;
export type WantCopy = (typeof WANT_COPIES)[number];
