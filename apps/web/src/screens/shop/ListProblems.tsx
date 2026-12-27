'use client';
import { SPORTS } from '@app/domain';

import type { ApiError, Route } from '../../api/call.ts';
import { otherText, refusalText } from '../../api/refusals.ts';
import { isUnclear } from '../../api/repeat.ts';
import { Select } from '../../parts/Field.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { run } from '../../run.ts';
import { SPORT_NAMES } from '../../text/card-name.ts';
import { fileText, lacksSport, mistakeLines, mistakesOf } from './cells.ts';
import type { Sport } from './import.tsx';
import type { FileProblem } from './list-file.ts';

interface ListProblemsProps {
  /** The request that only looks through the list. */
  by: { route: Route; error: ApiError | undefined; goesOnAt: number | undefined };
  /** Found on the phone already. */
  fileProblem: FileProblem | undefined;
  sport: Sport | undefined;
  /** For a list that does not say it. */
  onSport: (sport: Sport) => Promise<void>;
  onAgain: (() => unknown) | undefined;
}

/** Why a list cannot be added as it is, and where. */
export function ListProblems({ by, fileProblem, sport, onSport, onAgain }: ListProblemsProps) {
  const { error, route, goesOnAt } = by;
  if (fileProblem) return <Note kind="bad" text={otherText('file', fileProblem)} />;
  if (error === undefined || error.code === 'already_imported') return null;
  if (goesOnAt === undefined && isUnclear(error)) {
    return (
      <Note
        kind="bad"
        text="Your list did not get through. Nothing was added."
        {...(onAgain && { action: { label: 'Try again', onTap: onAgain } })}
      />
    );
  }
  const { details = [], status } = error;
  // Also between the mistakes in the rows: all of them together have too many cards.
  const ofFile =
    error.code === 'invalid_file' ? details[0] : details.find(({ path }) => path === '/file');
  if (status === 413) return <Note kind="bad" text={otherText('file', 'too_many_rows')} />;
  if (ofFile) return <Note kind="bad" text={fileText(ofFile)} />;
  if (error.code !== 'invalid_rows') return <Refused by={by} {...(onAgain && { onAgain })} />;
  const mistakes = mistakesOf(details);
  // The API stops counting out loud after a while.
  const count = details.length < 200 ? mistakes.length : `${mistakes.length} or more`;
  const text =
    count === 1 ? otherText('file', 'one_mistake') : refusalText(route, error, { count }).text;
  return (
    <>
      <Note kind="bad" text={text} />
      {lacksSport(details) && (
        <section className="panel">
          <Select
            label="Which sport is it?"
            hint="Your list does not say it."
            empty="Choose a sport"
            value={sport ?? ''}
            onValue={(chosen) => run(() => onSport(chosen))}
            options={SPORTS.map((one) => ({ value: one, label: SPORT_NAMES[one] }))}
          />
        </section>
      )}
      <ul className="panel cell-lines">
        {mistakeLines(mistakes).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>Correct them in your sheet, and choose it again.</p>
    </>
  );
}
