export const REPORT_SUBJECTS = ['item', 'message', 'person', 'rating'] as const;
export type ReportSubject = (typeof REPORT_SUBJECTS)[number];

export const REPORT_REASONS = [
  'scam',
  'fake',
  'stolen',
  'wrong_card',
  'gone',
  'impersonation',
  'abuse',
  'spam',
  'other',
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

/** What our own check found. Nobody can send these. */
export const FOUND_REASONS = ['same_cert', 'photo_of_other'] as const;

/** Some reasons only make sense for one kind of thing. */
const ONLY_FOR: Partial<Record<ReportReason, ReportSubject>> = {
  wrong_card: 'item',
  gone: 'item',
  impersonation: 'person',
};
export const isReasonFor = (reason: ReportReason, subject: ReportSubject): boolean =>
  (ONLY_FOR[reason] ?? subject) === subject;

/** How a report was closed. none: there was nothing to do. */
export const REPORT_DECISIONS = ['none', 'removed', 'warned', 'suspended'] as const;
export type ReportDecision = (typeof REPORT_DECISIONS)[number];

/** A message and a person cannot be taken down. */
export const isRemovable = (subject: ReportSubject): boolean =>
  subject === 'item' || subject === 'rating';
