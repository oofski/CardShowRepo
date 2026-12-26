/** What an admin has done, as the person reads it. */
export const NOTICE_KINDS = ['item_removed', 'rating_removed', 'warning', 'suspended'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** withdrawn also undoes what was done. */
export const NOTICE_STATES = ['sent', 'answered', 'kept', 'withdrawn'] as const;
export type NoticeState = (typeof NOTICE_STATES)[number];
/** What can happen to a notice has the name of the state after it. */
export type NoticeEvent = Exclude<NoticeState, 'sent'>;

const FROM: Record<NoticeEvent, readonly NoticeState[]> = {
  answered: ['sent'], // once
  kept: ['answered'],
  withdrawn: ['sent', 'answered', 'kept'],
};

/** The state after an event, or undefined when it is not possible. */
export function noticeAfter(state: NoticeState, event: NoticeEvent): NoticeState | undefined {
  return FROM[event].includes(state) ? event : undefined;
}
