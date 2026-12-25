import { z } from 'zod';

// Control characters and characters that turn text around. The database rejects some of them, and others
// make a name look like someone else's.
const PLAIN = /^[^\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]*$/u;

/** One line of text that a person typed. */
export const lineSchema = (maxLength: number) =>
  z.string().trim().min(1).max(maxLength).regex(PLAIN);

/** Stored and compared in lower case, as Supabase Auth does. */
export const emailSchema = z.email().max(254).toLowerCase();

const RESERVED = new Set(['admin', 'administrator', 'moderator', 'official', 'staff', 'support']);

/** The handle of an existing account. The database checks the same pattern. */
export const handleSchema = z.string().regex(/^[a-z0-9_]{3,20}$/);

/** A public name that is easy to type and hard to confuse. */
export const newHandleSchema = handleSchema.refine(
  (handle) => !RESERVED.has(handle),
  'This handle is reserved',
);
