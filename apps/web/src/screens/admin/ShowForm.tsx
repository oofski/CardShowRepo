'use client';
import { Button } from '../../parts/Button.tsx';
import { Field, Select } from '../../parts/Field.tsx';
import { type ShowDraft, ZONES } from './show-draft.ts';

interface ShowFieldsProps {
  value: ShowDraft;
  onChange: (value: ShowDraft) => void;
  problems: (path: string) => string | undefined;
  /** What a colleague has saved in the meantime. */
  now?: (name: TextName) => string | undefined;
  nowDays?: string | undefined;
  /** Only we say who runs a show. */
  hasOrganizer: boolean;
}
type TextName = Exclude<keyof ShowDraft, 'days'>;

const FIELDS: { name: TextName; label: string; hint?: string; type?: 'url' }[] = [
  { name: 'name', label: 'Name of the show' },
  { name: 'venue', label: 'Hall', hint: 'Such as Convention Center, Hall B' },
  { name: 'city', label: 'City' },
  { name: 'region', label: 'State', hint: 'Such as TX' },
];

/** Everything about a show. Its hours are those on its own door, wherever the phone is. */
export function ShowFields({
  value,
  onChange,
  problems,
  now = () => undefined,
  nowDays,
  hasOrganizer,
}: ShowFieldsProps) {
  const set = (change: Partial<ShowDraft>) => onChange({ ...value, ...change });
  const zones = { [value.timeZone]: value.timeZone, ...ZONES };
  const zoneNow = now('timeZone');
  return (
    <>
      {FIELDS.map(({ name, ...rest }) => (
        <Field
          key={name}
          {...rest}
          isRequired
          autoCapitalize="words"
          value={value[name]}
          onValue={(text) => set({ [name]: text })}
          problem={problems(`/${name}`)}
          now={now(name)}
        />
      ))}
      <Select
        label="Time zone"
        value={value.timeZone}
        onValue={(timeZone) => set({ timeZone })}
        options={Object.entries(zones).map(([zone, label]) => ({ value: zone, label }))}
        problem={problems('/timeZone')}
        now={zoneNow && (ZONES[zoneNow] ?? zoneNow)}
      />
      <Days days={value.days} onDays={(days) => set({ days })} problems={problems} />
      {nowDays !== undefined && <p className="now">Now: {nowDays}</p>}
      <Field
        label="Page of the show"
        hint="Starts with https. Tickets and special hours belong there."
        type="url"
        inputMode="text"
        autoCapitalize="none"
        value={value.website}
        onValue={(website) => set({ website })}
        problem={problems('/website')}
        now={now('website')}
      />
      {hasOrganizer && (
        <Field
          label="Who runs it?"
          hint="Their short name with the @. They see this page, and nothing else for admins. Empty: only we do."
          autoCapitalize="none"
          value={value.organizer}
          onValue={(organizer) => set({ organizer })}
          problem={problems('/organizerHandle')}
          now={now('organizer')}
        />
      )}
    </>
  );
}

interface DaysProps {
  days: ShowDraft['days'];
  onDays: (days: ShowDraft['days']) => void;
  problems: (path: string) => string | undefined;
}

const HOURS = [
  { name: 'opens', label: 'Opens' },
  { name: 'closes', label: 'Closes' },
] as const;

function Days({ days, onDays, problems }: DaysProps) {
  const last = days.at(-1);
  return (
    <>
      {days.map((day, index) => {
        const set = (change: Partial<typeof day>) =>
          onDays(days.with(index, { ...day, ...change }));
        return (
          <fieldset key={index} className="panel stack">
            <legend className="sr">Day {index + 1}</legend>
            <Field
              label={`Day ${index + 1}`}
              type="date"
              isRequired
              value={day.date}
              onValue={(date) => set({ date })}
              problem={
                problems(`/days/${index}/date`) ?? (index === 0 ? problems('/days') : undefined)
              }
            />
            <div className="two">
              {HOURS.map(({ name, label }) => (
                <Field
                  key={name}
                  label={label}
                  type="time"
                  isRequired
                  value={day[name]}
                  onValue={(time) => set({ [name]: time })}
                  problem={problems(`/days/${index}/${name}`)}
                />
              ))}
            </div>
            {days.length > 1 && (
              <Button onTap={() => onDays(days.filter((_, place) => place !== index))}>
                Take out day {index + 1}
              </Button>
            )}
          </fieldset>
        );
      })}
      <Button icon="plus" onTap={() => last && onDays([...days, { ...last, date: '' }])}>
        One more day
      </Button>
    </>
  );
}
