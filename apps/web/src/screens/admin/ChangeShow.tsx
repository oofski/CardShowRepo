'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import { notThere } from '../../api/repeat.ts';
import type { ManagedShow } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { useServices } from '../../services.tsx';
import { showDay, showHours } from '../../text/times.ts';
import { changesOf, isSavedElsewhere } from './changes.ts';
import { NOBODY } from './handle.ts';
import { ABOUT_SHOW, ROSTER } from './Roster.tsx';
import { draftOf, isMoved, type ShowDraft, toShow } from './show-draft.ts';
import { ShowFields } from './ShowForm.tsx';

interface ChangeShowProps {
  /** As it is now. It can change while the form is open. */
  show: ManagedShow;
  isAdmin: boolean;
  onDone: () => void;
}

const dayLine = (day: ManagedShow['days'][number]) => `${showDay(day.date)}, ${showHours(day)}`;

/** What somebody has typed stays when a colleague saves something else meanwhile, and they see what that is. */
export function ChangeShow({ show, isAdmin, onDone }: ChangeShowProps) {
  const { call } = useServices();
  const queries = useQueryClient();
  const [before] = useState(() => draftOf(show));
  const [draft, setDraft] = useState(before);
  const change = useSend('PATCH /v1/shows/{showId}', { refresh: ABOUT_SHOW });
  const present = draftOf(show);
  const isElsewhere = (name: keyof ShowDraft) => isSavedElsewhere(name, { before, draft, present });
  const problems = problemsOf(change.error);
  const isNobody = change.error?.status === 404;
  const path = { showId: show.id };

  async function save() {
    const changes = changesOf(draft, before);
    if (changes.days && isMoved(changes.days, present.days)) {
      const isSure = await ask({
        title: 'Move the show to other days?',
        text: 'All sellers are asked again whether they will be there. Nobody sees their tables until they say yes.',
        yes: 'Move it',
        no: 'Go back',
        careful: true,
      });
      if (!isSure) return;
    }
    const whole = toShow(draft);
    const { days, organizer, website, ...texts } = changes;
    const wanted = {
      ...texts,
      ...(days && { days }),
      ...(website !== undefined && { website: whole.website ?? null }),
      ...(organizer !== undefined && { organizerHandle: whole.organizerHandle ?? null }),
    };
    const { answer, error } = await change.send({
      path,
      body: { version: show.version, ...wanted },
    });
    if (error === undefined) return finish(answer);
    if (error.code !== 'version_conflict') return;
    // Perhaps it was our own first try, whose answer got lost.
    const fresh = await call(ROSTER, { path }).catch(() => undefined);
    if (fresh && notThere(changes, draftOf(fresh.show)).length === 0) finish(fresh.show);
  }
  const finish = (saved: ManagedShow) => {
    // At once. Until the page has loaded again, the next change would meet this one as that of somebody else.
    queries.setQueryData<Answer<typeof ROSTER>>(
      [ROSTER, { path }],
      (roster) => roster && { ...roster, show: saved },
    );
    toast('Saved.');
    onDone();
  };
  return (
    <Form onSend={save} error={change.error}>
      <ShowFields
        value={draft}
        onChange={setDraft}
        hasOrganizer={isAdmin}
        problems={(at) => (at === '/organizerHandle' && isNobody ? NOBODY : problems(at))}
        now={(name) => (isElsewhere(name) ? present[name] || 'empty' : undefined)}
        nowDays={isElsewhere('days') ? show.days.map(dayLine).join(' · ') : undefined}
      />
      {!isNobody && <Refused by={change} onAgain={save} />}
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={change.isSending}
        isDisabled={Object.keys(changesOf(draft, before)).length === 0}
      >
        Save
      </Button>
    </Form>
  );
}
