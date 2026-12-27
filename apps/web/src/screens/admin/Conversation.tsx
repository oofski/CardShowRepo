'use client';
import { useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { timeText } from '../../text/times.ts';
import { takeFocus } from '../shop/is-here.ts';

const ROUTE = 'GET /v1/admin/reports/{reportId}/conversation';
type Message = Answer<typeof ROUTE>['messages'][number];

/** What two people wrote to each other. Each look is written down, so it is only loaded when somebody says so. */
export function Conversation({ reportId }: { reportId: string }) {
  const read = useSend(ROUTE);
  const [messages, setMessages] = useState<Message[]>();
  const [isMore, setMore] = useState(false);

  async function load() {
    const [first] = messages ?? [];
    const { answer } = await read.send({
      path: { reportId },
      ...(first && { query: { before: first.number } }),
    });
    if (answer === undefined) return;
    setMessages([...answer.messages, ...(messages ?? [])]);
    setMore(answer.isMore);
  }
  async function begin() {
    const isSure = await ask({
      title: 'Read the conversation?',
      text: 'It is private. We write down that you have read it.',
      yes: 'Read it',
      no: 'Go back',
    });
    if (isSure) await load();
  }
  if (messages === undefined) {
    return (
      <>
        <Button kind="second" needsConnection isBusy={read.isSending} onTap={begin}>
          Read the conversation
        </Button>
        <Refused by={read} onAgain={load} />
      </>
    );
  }
  return (
    <section className="panel stack">
      <h2 ref={takeFocus} tabIndex={-1}>
        The conversation
      </h2>
      {isMore && (
        <Button isBusy={read.isSending} onTap={load}>
          Earlier messages
        </Button>
      )}
      <Refused by={read} onAgain={load} />
      <ol className="stack">
        {messages.map(({ number, from, writer, body, sentAt }) => (
          <li key={number}>
            <p className="muted">
              {writer.displayName} @{writer.handle}, the {from}, {timeText(sentAt)}
            </p>
            <p className="admin-typed">{body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
