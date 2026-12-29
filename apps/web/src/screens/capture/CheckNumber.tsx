'use client';
import type { Grader } from '@app/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { type Answer, ApiError } from '../../api/call.ts';
import { callFor } from '../../api/needs.ts';
import { loadChanged } from '../../api/queries.ts';
import { Button } from '../../parts/Button.tsx';
import { GraderLink } from '../../parts/GraderLink.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { useSettings } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { takeFocus } from '../shop/focus.ts';

const CHECK = 'POST /v1/items/{itemId}/cert-check';
type Said = Answer<typeof CHECK>;

function textOf({ grader, status, grade, gradeFits }: Said): string {
  if (status === 'not_found') return `${grader} does not know this number.`;
  if (status === 'inactive') return `${grader} has withdrawn this number.`;
  if (gradeFits) return `${grader} knows this number, with the same grade.`;
  if (gradeFits === false) return `${grader} has another grade for this number: ${grade}.`;
  // The two cannot be compared. The seller sees both.
  const more = grade === null ? '' : `, with the grade ${grade}`;
  return `${grader} knows this number${more}.`;
}

/** As the page has it from the last time that it was saved. */
interface Slab {
  grader: Grader;
  certNumber: string;
  /** '' = none. */
  grade: string;
}

/** The API compares with what is saved by now, and somebody on the team can have changed that a moment ago. */
const isAbout = (said: Said, { grader, certNumber, grade }: Slab): boolean =>
  said.grader === grader &&
  said.certNumber === certNumber &&
  (said.gradeFits === null || (grade !== '' && said.gradeFits === (said.grade === grade)));

/** It comes in place of the button. Whoever types somewhere else by now stays there. */
const goOnHere = (answer: HTMLElement | null): void => {
  if (document.activeElement === document.body) takeFocus(answer);
};

interface CheckNumberProps extends Slab {
  itemId: string;
}

/**
 * The link to the grader, and beside it what the grader says about the number of an own slab. Nobody has allowed us to
 * keep that (Q3). So it is only in the state of this page, and gone with it.
 */
export function CheckNumber({ itemId, grader, certNumber, grade }: CheckNumberProps) {
  const { call } = useServices();
  const queries = useQueryClient();
  // Missing in what an older app has kept on this phone.
  const isOffered = useSettings()?.graderChecks?.includes(grader) ?? false;
  const [isBusy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said>();
  const [error, setError] = useState<ApiError>();

  async function check(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      // Not with useSend(), which sends it again when no answer came: each try is one of the few of a day.
      const answer = await callFor(call, CHECK, { path: { itemId } });
      if (isAbout(answer, { grader, certNumber, grade })) setSaid(answer);
      else await loadChanged(queries, ['GET /v1/items/{itemId}']);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError(CHECK, 0));
    } finally {
      setBusy(false);
    }
  }

  const link = <GraderLink grader={grader} certNumber={certNumber} />;
  if (!isOffered) return link;
  return (
    <div className="stack tight asked-grader">
      <div className="line">
        {link}
        {said === undefined && (
          <Button kind="second" isBusy={isBusy} onTap={check} needsConnection>
            Check with {grader}
          </Button>
        )}
      </div>
      {said && (
        <Note
          kind={said.gradeFits === false || said.status !== 'found' ? 'warn' : 'info'}
          text={
            <span ref={goOnHere} tabIndex={-1}>
              {textOf(said)}
            </span>
          }
        />
      )}
      <Refused by={{ route: CHECK, error }} values={{ grader }} />
      {(said ?? error) && (
        <p className="hint">
          A real number can be on a fake slab. Compare the slab with its record.
        </p>
      )}
    </div>
  );
}
