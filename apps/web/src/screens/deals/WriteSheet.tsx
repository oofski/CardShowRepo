'use client';
import { useEffect, useRef, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { signInFirst } from '../../auth/steps.ts';
import { Button } from '../../parts/Button.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useWho } from '../../person.tsx';
import { go } from '../../router.tsx';
import { useServices } from '../../services.tsx';
import { useIsHere } from '../../here.ts';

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

/** A clock that is off by less stays as it is, see clock.ts. */
const CLOCK_MS = 30_000;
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
  const refresh = ['GET /v1/threads', 'GET /v1/threads/{threadId}/messages'] as const;
  const first = useSend('POST /v1/threads', { refresh });
  // Each new conversation counts, and somebody can only begin so many of them in an hour.
  const next = useSend('POST /v1/threads/{threadId}/messages', { refresh });
  const [isLooking, setLooking] = useState(false);
  const sent = first.error ? first : next;
  const isHere = useIsHere();
  /** By the clock of the API. */
  const begunAt = useRef<number>(undefined);

  // Nobody waits for the answer. Whoever has begun to type stays here, and it goes into the same conversation.
  const isUntouched = text === '';
  useEffect(() => {
    if (threadId !== undefined && isUntouched) go(pageOf(threadId));
  }, [threadId, isUntouched]);

  async function send() {
    const open = (id: string) => {
      if (isHere.current) go(pageOf(id));
      else toast('Your message is sent.');
    };
    if (who.state === 'nobody' || who.state === 'no_account') {
      go(signInFirst(location.pathname + location.search, { what: 'message', itemId, text }));
      return;
    }
    if (threadId !== undefined) {
      const { answer } = await next.send({
        path: { threadId },
        body: { clientId: next.clientId, body: text },
      });
      if (answer !== undefined) open(threadId);
      return;
    }
    begunAt.current ??= now();
    const { answer, error } = await first.send({
      body: { clientId: first.clientId, itemId, body: text },
    });
    if (answer !== undefined) open(answer.thread.id);
    if (error?.code !== 'not_found') return;
    // The card is gone by now, and the first try can have arrived before that.
    setLooking(true);
    const found = await findSent().finally(() => setLooking(false));
    if (found !== undefined) open(found);
  }

  /** Not the one with another seller, whom they have asked the same: its card is still there, or it is older. */
  async function findSent(): Promise<string | undefined> {
    const since = (begunAt.current ?? now()) - CLOCK_MS;
    const { threads } = await call('GET /v1/threads', { query: { side: 'buying' } }).catch(
      (): Pick<Answer<'GET /v1/threads'>, 'threads'> => ({ threads: [] }),
    );
    return threads.find(
      ({ itemId: about, lastMessage }) =>
        about === null &&
        lastMessage?.from === 'buyer' &&
        lastMessage.body === text.trim() &&
        Date.parse(lastMessage.sentAt) >= since,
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
