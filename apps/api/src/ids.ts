import { createHash } from 'node:crypto';

/**
 * The id of something that a phone sends, made from whom it belongs to and the id that the phone gave it. So
 * the same thing sent twice is saved once, and nobody can take the id of someone else.
 */
export function idFor(owner: string, clientId: string): string {
  const hash = createHash('sha256').update(`${owner}:${clientId.toLowerCase()}`).digest('hex');
  const parts = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    `8${hash.slice(13, 16)}`,
    `a${hash.slice(17, 20)}`,
  ];
  return [...parts, hash.slice(20, 32)].join('-');
}
