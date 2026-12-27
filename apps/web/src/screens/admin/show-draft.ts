import type { Input } from '../../api/call.ts';
import type { ManagedShow } from '../../api/schema.ts';
import { toHandle } from './handle.ts';

export interface ShowDraft {
  name: string;
  venue: string;
  city: string;
  region: string;
  timeZone: string;
  website: string;
  days: { date: string; opens: string; closes: string }[];
  /** The handle of who runs the show besides us. Empty: nobody. */
  organizer: string;
}

export const EMPTY_SHOW: ShowDraft = {
  name: '',
  venue: '',
  city: '',
  region: '',
  timeZone: 'America/Chicago',
  website: '',
  days: [{ date: '', opens: '09:00', closes: '17:00' }],
  organizer: '',
};

export const draftOf = ({ website, organizer, days, ...show }: ManagedShow): ShowDraft => ({
  name: show.name,
  venue: show.venue,
  city: show.city,
  region: show.region,
  timeZone: show.timeZone,
  website: website ?? '',
  days: days.map(({ date, opens, closes }) => ({ date, opens, closes })),
  organizer: organizer?.handle ?? '',
});

/** For the API, which has null where the form is empty. A name that is none goes there too, and comes back as a mistake. */
export function toShow({
  website,
  organizer,
  ...draft
}: ShowDraft): Input<'POST /v1/shows'>['body'] {
  const name = organizer.trim();
  return {
    ...draft,
    website: website.trim() || null,
    organizerHandle: name === '' ? null : toHandle(name) || name,
  };
}

/** Another value than the one that the form began with. */
const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * What somebody has changed in the form. The rest is left out, so that nobody writes over what a colleague has saved
 * meanwhile without seeing it.
 */
export function changesOf(draft: ShowDraft, before: ShowDraft): Partial<ShowDraft> {
  const names = Object.keys(before) as (keyof ShowDraft)[]; // of an object that was just made
  return Object.fromEntries(
    names.filter((name) => differs(draft[name], before[name])).map((name) => [name, draft[name]]),
  );
}

/** Whether a colleague has saved something since the form was opened, and it is not what stands in the form. */
export const isSavedElsewhere = (
  name: keyof ShowDraft,
  { before, draft, present }: Record<'before' | 'draft' | 'present', ShowDraft>,
): boolean => differs(present[name], before[name]) && differs(present[name], draft[name]);

/** A day that was not there before asks all sellers again. */
export const isMoved = (days: ShowDraft['days'], before: ShowDraft['days']): boolean =>
  days.some(({ date }) => !before.some((day) => day.date === date));

/** Where card shows are. Another one that a show has already is added to the list. */
export const ZONES: Record<string, string> = {
  'America/New_York': 'Eastern, such as New York',
  'America/Chicago': 'Central, such as Dallas',
  'America/Denver': 'Mountain, such as Denver',
  'America/Phoenix': 'Arizona',
  'America/Los_Angeles': 'Pacific, such as Los Angeles',
  'America/Anchorage': 'Alaska',
  'Pacific/Honolulu': 'Hawaii',
};
