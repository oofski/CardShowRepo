'use client';
import { useEffect, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { signInFirst } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { useWho } from '../../person.tsx';
import { go } from '../../router.tsx';
import { useServices } from '../../services.tsx';

interface WriteSheetProps {
  /** The card that the message is about. */
  itemId: string;
  /** Typed before the person had to sign in, see takeWish(). */
  text?: string;
  isOpen: boolean;
  onClose: () => void;
}

/** The first message to a seller. When there is a conversation about the card already, it opens that one. */
export function WriteSheet({ isOpen, onClose, ...form }: WriteSheetProps) {
  return (
    <Sheet title="Message the seller" isOpen={isOpen} onClose={onClose}>
      <WriteForm {...form} />
    </Sheet>
  );
}

const pageOf = (threadId: string) => `/deals/messages/${threadId}`;

function WriteForm({ itemId, text: typedBefore = '' }: Pick<WriteSheetProps, 'itemId' | 'text'>) {
  const { call } = useServices();
  const who = useWho();
  const [text, setText] = useState(typedBefore);
  const known = useAnswer(
    'GET /v1/threads',
    who.state === 'account' ? { query: { side: 'buying', itemId } } : 'skip',
  );
  const threadId = known.data?.threads[0]?.id;
  const refresh = ['GET /v1/threads'] as const;
  const first = useSend('POST /v1/threads', { refresh });
  // Each new conversation counts, and somebody can only begin so many of them in an hour.
  const next = useSend('POST /v1/threads/{threadId}/messages', { refresh });
  const [isLooking, setLooking] = useState(false);
  const sent = first.error ? first : next;

  // Nobody waits for the answer. Whoever has begun to type stays here, and it goes into the same conversation.
  const isUntouched = text === '';
  useEffect(() => {
    if (threadId !== undefined && isUntouched) go(pageOf(threadId));
  }, [threadId, isUntouched]);

  async function send() {
    if (who.state === 'nobody' || who.state === 'no_account') {
      go(signInFirst(location.pathname + location.search, { what: 'message', itemId, text }));
      return;
    }
    if (threadId !== undefined) {
      const { answer } = await next.send({
        path: { threadId },
        body: { clientId: next.clientId, body: text },
      });
      if (answer !== undefined) go(pageOf(threadId));
      return;
    }
    const { answer, error } = await first.send({
      body: { clientId: first.clientId, itemId, body: text },
    });
    if (answer !== undefined) go(pageOf(answer.thread.id));
    if (error?.code !== 'not_found') return;
    // The card is gone by now, and the first try can have arrived before that.
    setLooking(true);
    const found = await findSent().finally(() => setLooking(false));
    if (found !== undefined) go(pageOf(found));
  }

  async function findSent(): Promise<string | undefined> {
    const { threads } = await call('GET /v1/threads', { query: { side: 'buying' } }).catch(
      (): Pick<Answer<'GET /v1/threads'>, 'threads'> => ({ threads: [] }),
    );
    return threads.find(
      ({ lastMessage }) => lastMessage?.from === 'buyer' && lastMessage.body === text.trim(),
    )?.id;
  }

  const isBusy = first.isSending || next.isSending || isLooking;
  return (
    <Form onSend={send} error={sent.error}>
      <Field
        label="Your message"
        isLong
        isRequired
        autoCapitalize="sentences"
        value={text}
        onValue={setText}
        problem={problemsOf(sent.error)('/body')}
      />
      {!isLooking && <Refused by={sent} onAgain={send} />}
      <Button kind="main" isSubmit isBusy={isBusy} needsConnection>
        Send
      </Button>
    </Form>
  );
}
