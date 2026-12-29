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

interface CheckNumberProps {
  itemId: string;
  grader: Grader;
  /** As it is saved. */
  certNumber: string;
}

/**
 * The link to the grader, and beside it what the grader says about the number of an own slab. Nobody has allowed us to
 * keep that (Q3). So it is only in the state of this page, and gone with it.
 */
export function CheckNumber({ itemId, grader, certNumber }: CheckNumberProps) {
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
      const isThisOne = answer.grader === grader && answer.certNumber === certNumber;
      if (isThisOne) setSaid(answer);
      // Somebody on the team has just saved another number, and this was about that one.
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
          text={textOf(said)}
        />
      )}
      {/* Without a number for our support it is not from our API, and then nobody knows whether the grader was asked. */}
      <Refused
        by={{ route: CHECK, error }}
        values={error?.requestId === undefined ? {} : { grader }}
      />
      {(said ?? error) && (
        <p className="hint">
          A real number can be on a fake slab. Compare the slab with its record.
        </p>
      )}
    </div>
  );
}
