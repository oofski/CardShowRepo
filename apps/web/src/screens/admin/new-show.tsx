'use client';
import { useState } from 'react';

import { problemsOf } from '../../api/refusals.ts';
import { isUnclear } from '../../api/repeat.ts';
import { useSend } from '../../api/use-send.ts';
import { Button } from '../../parts/Button.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { toast } from '../../parts/toast.tsx';
import { replace } from '../../router.tsx';
import { useIsHere } from '../shop/here.ts';
import { EMPTY_SHOW, toShow } from './show-draft.ts';
import { ShowFields } from './ShowForm.tsx';

export default function NewShow() {
  const isHere = useIsHere();
  const [draft, setDraft] = useState(EMPTY_SHOW);
  const add = useSend('POST /v1/shows', { refresh: ['GET /v1/shows'] });
  const problems = problemsOf(add.error);
  // The only thing in this request that can be missing.
  const isNobody = add.error?.status === 404;

  async function send() {
    const { answer } = await add.send({ body: toShow(draft) });
    if (answer === undefined) return;
    toast('Everyone sees the show now.');
    if (isHere.current) replace(`/shows/${answer.id}/manage`);
  }
  return (
    <Frame title="New show" back="/admin">
      <div className="narrow">
        <Form onSend={send} error={add.error}>
          <ShowFields
            value={draft}
            onChange={setDraft}
            hasOrganizer
            problems={(path) => (path === '/organizerHandle' && isNobody ? NOBODY : problems(path))}
          />
          {!isNobody && <Refused by={add} />}
          {add.error && isUnclear(add.error) && (
            <Button kind="second" href="/admin">
              Look at the shows
            </Button>
          )}
          <Button kind="main" isSubmit needsConnection isBusy={add.isSending}>
            Add the show
          </Button>
        </Form>
      </div>
    </Frame>
  );
}

export const NOBODY = 'We do not find anybody with this name.';
