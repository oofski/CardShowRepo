import type { Answer } from '../../api/call.ts';

type Notice = Answer<'GET /v1/me/notices'>['notices'][number];

/** What we have done. */
export const DONE: Record<Notice['kind'], string> = {
  item_removed: 'We have taken this card down.',
  rating_removed: 'We have removed your rating.',
  warning: 'This is a warning.',
  suspended: 'We have locked your account.',
};

/** Why, for the person themselves. */
export const REASONS: Record<Notice['reason'], string> = {
  scam: 'Somebody was cheated, or nearly.',
  fake: 'The card is not real.',
  stolen: 'The card belongs to somebody else.',
  wrong_card: 'It is another card than the one that you describe.',
  gone: 'You did not have the card any more.',
  impersonation: 'You used the name of somebody else.',
  abuse: 'You insulted or threatened somebody.',
  spam: 'You sent messages that nobody wanted.',
  other: 'Another reason.',
};

/** What became of the answer. `isKept`: it stays as it is. */
export function outcomeText(kind: Notice['kind'], isKept: boolean): string {
  if (isKept) return 'We have read your answer. It stays as it is.';
  const undone: Partial<typeof DONE> = {
    // Not who sees it: in a collection that is shown everybody does at once.
    item_removed: 'We have taken this back. The card is for sale again only when you say so.',
    suspended: 'We have taken this back. Your account is open again.',
  };
  return undone[kind] ?? 'We have taken this back.';
}
