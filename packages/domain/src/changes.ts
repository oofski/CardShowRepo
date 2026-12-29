/** Where the owner wants a change of the app: on phones, on computers, or on both. */
export const CHANGE_PLACES = ['phone', 'computer', 'both'] as const;
export type ChangePlace = (typeof CHANGE_PLACES)[number];

/** later: not now, and nobody has promised it. */
export const CHANGE_STATES = ['new', 'doing', 'live', 'later'] as const;
export type ChangeState = (typeof CHANGE_STATES)[number];

/** Those that somebody still has to do. They come first in the list. */
export const OPEN_CHANGES = ['new', 'doing'] as const satisfies ChangeState[];
