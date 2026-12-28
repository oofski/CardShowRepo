'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useList } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { useWho } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import { dayText } from '../../text/times.ts';
import { DONE, outcomeText, REASONS } from './notice-texts.ts';
import { SignOut } from './SignOut.tsx';
import './people.css';

const ROUTE = 'GET /v1/me/notices';
type Notice = Answer<typeof ROUTE>['notices'][number];

/** What we have decided about somebody. Whoever is locked out sees this page and no other. */
export default function Notices() {
  const isLocked = useWho().state === 'suspended';
  const list = useList(ROUTE, {});
  const [answering, setAnswering] = useState<Notice>();
  const notices = list.data?.flatMap((page) => page.notices) ?? [];
  const { supportEmail } = useServices().app;
  const content = (
    <div className="narrow stack">
      {isLocked && <p>Your account is locked. Here is why, and you can answer once.</p>}
      <Loaded by={list}>
        {() =>
          notices.length === 0 ? (
            <Empty text="No messages from us." />
          ) : (
            <>
              {notices.map((notice) => (
                <OneNotice key={notice.id} notice={notice} onAnswer={() => setAnswering(notice)} />
              ))}
              <More list={list} />
            </>
          )
        }
      </Loaded>
      {isLocked && (
        <p>
          Something else? Write to <a href={`mailto:${supportEmail}`}>{supportEmail}</a>.
        </p>
      )}
      <Sheet
        title="Your answer"
        isOpen={answering !== undefined}
        onClose={() => setAnswering(undefined)}
      >
        {answering && <AnswerForm notice={answering} onDone={() => setAnswering(undefined)} />}
      </Sheet>
    </div>
  );
  if (!isLocked) {
    return (
      <Frame title="Messages from us" back="/account">
        {content}
      </Frame>
    );
  }
  // All tabs would lead back here.
  const signOut = (
    <div className="wide">
      <SignOut kind="second" />
    </div>
  );
  return (
    <Frame title="Messages from us" icons={<></>} bar={signOut}>
      {content}
    </Frame>
  );
}

function OneNotice({ notice, onAnswer }: { notice: Notice; onAnswer: () => void }) {
  const { kind, reason, note, item, rating, createdAt, canAnswer, answer, outcome } = notice;
  return (
    <article className="panel stack tight">
      <h2>{DONE[kind]}</h2>
      <p className="muted">{dayText(createdAt)}</p>
      {item && <p>{item.title}</p>}
      {rating && (
        <p>
          {rating.itemTitle}: {rating.stars} of 5 stars
          {rating.comment !== null && <span className="pre">. {rating.comment}</span>}
        </p>
      )}
      <p>
        <b>{REASONS[reason]}</b>
      </p>
      <p className="pre">{note}</p>
      {answer && (
        <p>
          <span className="muted">You wrote on {dayText(answer.at)}: </span>
          <span className="pre">{answer.text}</span>
        </p>
      )}
      {outcome ? (
        <>
          <p>
            <b>{outcomeText(kind, outcome.kept)}</b>
          </p>
          {outcome.note !== null && <p className="pre">{outcome.note}</p>}
        </>
      ) : (
        answer && <p>We read your answer and decide. You hear from us here.</p>
      )}
      {canAnswer && (
        <Button kind="second" onTap={onAnswer}>
          Answer
        </Button>
      )}
    </article>
  );
}

function AnswerForm({ notice, onDone }: { notice: Notice; onDone: () => void }) {
  const [text, setText] = useState('');
  const answer = useSend('POST /v1/me/notices/{noticeId}/answer', {
    refresh: [ROUTE, 'GET /v1/items/{itemId}'],
  });
  async function send() {
    const isSure = await ask({
      title: 'You can send this once.',
      yes: 'Send it',
      no: 'Go on writing',
    });
    if (!isSure) return;
    const { error } = await answer.send({ path: { noticeId: notice.id }, body: { text } });
    if (error === undefined) onDone();
  }
  return (
    <Form onSend={send} error={answer.error}>
      <Field
        label="What do you want to tell us?"
        isLong
        isRequired
        maxLength={1_000}
        value={text}
        onValue={setText}
        problem={problemsOf(answer.error)('/text')}
      />
      <Refused by={answer} />
      <Button
        kind="main"
        isSubmit
        needsConnection
        isBusy={answer.isSending}
        isDisabled={text.trim() === ''}
      >
        Send
      </Button>
    </Form>
  );
}
