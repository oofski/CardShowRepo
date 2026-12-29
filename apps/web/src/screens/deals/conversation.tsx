'use client';
import './deals.css';

import { useId, useRef, useState } from 'react';

import type { Answer } from '../../api/call.ts';
import { now } from '../../api/clock.ts';
import { problemsOf } from '../../api/refusals.ts';
import type { Message, Thread } from '../../api/schema.ts';
import { useSend } from '../../api/use-send.ts';
import { readOwn, useOwn } from '../../kept.ts';
import { ask } from '../../parts/ask.tsx';
import { Button, IconButton } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { useMe } from '../../person.tsx';
import { timeText } from '../../text/times.ts';
import { ReportSheet } from '../browse/ReportSheet.tsx';
import { useOwnCard } from '../capture/own-list.ts';
import { type AskedConversation, useConversation } from './messages.ts';
import { goToEnd, useKeyboard, usePlace } from './place.ts';
import { useSeen } from './watched.ts';

export default function ConversationPage({ id }: { id: string }) {
  const asked = useConversation(id);
  useSeen(id);
  const { data } = asked;
  if (data === undefined) {
    return (
      <Frame title="Messages" back="/deals?tab=messages">
        <Loaded by={{ ...asked, data }}>{() => null}</Loaded>
      </Frame>
    );
  }
  return <Conversation asked={asked} data={data} />;
}

const draftOf = (threadId: string) => `draft:${threadId}`;

interface ConversationProps {
  asked: AskedConversation;
  data: Answer<'GET /v1/threads/{threadId}/messages'>;
}

function Conversation({ asked, data: { thread, messages } }: ConversationProps) {
  const { id, other, you, about, itemId, canWrite, isBlockedByYou } = thread;
  const [text, setText] = useOwn(draftOf(id), '');
  const [isMenu, setMenu] = useState(false);
  const [isPicking, setPicking] = useState(false);
  const [reported, setReported] = useState<string>();
  const start = useRef<HTMLDivElement>(null);
  useKeyboard(start);
  const isBehind = usePlace(messages, text);
  const newest = messages.at(-1);
  const [last] = useState(newest?.number ?? 0);
  const cardOf = useOwnCard();

  return (
    <Frame
      title={other.displayName}
      back="/deals?tab=messages"
      icons={<IconButton icon="more" label="More" onTap={() => setMenu(true)} />}
      bar={canWrite && <Write thread={thread} text={text} onText={setText} onSent={asked.add} />}
    >
      <div className="talk stack narrow" ref={start}>
        <Loaded by={{ ...asked, data: messages }}>
          {() => (
            <>
              <ul className="rows">
                <CardRow
                  item={about}
                  {...(itemId !== null && {
                    href: you === 'buyer' ? `/items/${itemId}` : cardOf(itemId),
                  })}
                >
                  <span className="muted">
                    With {other.displayName} @{other.handle}
                  </span>
                </CardRow>
              </ul>
              <More list={{ ...asked, data: undefined }} />
              {messages.length === 0 && <Empty text="No messages yet." />}
              <ol className="messages">
                {messages.map((message) => (
                  <OneMessage
                    key={message.number}
                    message={message}
                    thread={thread}
                    {...(isPicking && { onPick: () => setReported(message.id) })}
                  />
                ))}
              </ol>
            </>
          )}
        </Loaded>
        {/* For a screen reader, which would otherwise read the older ones too that appear above. */}
        <p className="sr" role="status">
          {newest &&
            newest.from !== you &&
            newest.number > last &&
            `New message from ${other.displayName}, ${timeText(newest.sentAt, now())}`}
        </p>
        {isPicking && (
          <Note
            kind="info"
            text="Which message do you want to report?"
            action={{ label: 'None', onTap: () => setPicking(false) }}
          />
        )}
        {!canWrite && (
          <Note
            kind="info"
            text={
              isBlockedByYou
                ? `You have blocked ${other.displayName}.`
                : 'You cannot write to each other any more.'
            }
            {...(isBlockedByYou && {
              action: { label: 'Blocked people', href: '/account/blocked' },
            })}
          />
        )}
        {isBehind && (
          <div className="behind">
            <Button kind="second" onTap={goToEnd}>
              New message
            </Button>
          </div>
        )}
      </div>
      <Menu
        thread={thread}
        isOpen={isMenu}
        onClose={() => setMenu(false)}
        onReport={() => {
          setMenu(false);
          setPicking(true);
        }}
      />
      <ReportSheet
        about={{ messageId: reported ?? '' }}
        isOpen={reported !== undefined}
        onClose={() => {
          setReported(undefined);
          setPicking(false);
        }}
      />
    </Frame>
  );
}

interface OneMessageProps {
  message: Message;
  thread: Thread;
  onPick?: () => void;
}

/** What somebody has typed is only ever text: no link in it can be tapped. */
function OneMessage({ message, thread: { you, other }, onPick }: OneMessageProps) {
  const { from, body, sentAt, writtenBy } = message;
  const isMine = from === you;
  return (
    <li className={isMine ? 'message mine' : 'message'}>
      <span className="sr">{isMine ? 'You' : other.displayName}:</span>
      <p className="message-text">{body}</p>
      <p className="muted">
        {timeText(sentAt, now())}
        {writtenBy && `, ${writtenBy.displayName}`}
      </p>
      {onPick && !isMine && <Button onTap={onPick}>Report this one</Button>}
    </li>
  );
}

interface WriteProps {
  thread: Thread;
  text: string;
  onText: (text: string | undefined) => void;
  onSent: (message: Message) => void;
}

function Write({ thread, text, onText, onSent }: WriteProps) {
  const id = useId();
  const message = useSend('POST /v1/threads/{threadId}/messages', {
    refresh: ['GET /v1/threads/{threadId}/messages', 'GET /v1/threads'],
  });
  const problem = problemsOf(message.error)('/body');
  const change = (next: string) => onText(next === '' ? undefined : next);

  async function send() {
    const sent = text;
    if (sent.trim() === '') return;
    const { answer } = await message.send({
      path: { threadId: thread.id },
      body: { clientId: message.clientId, body: sent },
    });
    if (answer === undefined) return;
    onSent(answer);
    // Somebody can go on typing while it is on its way, also after a look at another page. What is kept counts then.
    const typed = readOwn<string>(draftOf(thread.id)) ?? '';
    if (typed.startsWith(sent)) change(typed.slice(sent.length).trimStart());
  }
  return (
    <div className="write">
      {problem === undefined ? (
        <Refused by={message} onAgain={send} />
      ) : (
        <Note kind="bad" text={problem} />
      )}
      <div className="write-line">
        <label className="sr" htmlFor={id}>
          Message to {thread.other.displayName}
        </label>
        <textarea
          id={id}
          rows={1}
          autoComplete="off"
          autoCapitalize="sentences"
          placeholder="Your message"
          value={text}
          onChange={(event) => change(event.target.value)}
        />
        <Button
          kind="main"
          isBusy={message.isSending}
          isDisabled={text.trim() === ''}
          onTap={send}
          needsConnection
        >
          Send
        </Button>
      </div>
    </div>
  );
}

interface MenuProps {
  thread: Thread;
  isOpen: boolean;
  onClose: () => void;
  onReport: () => void;
}

function Menu({ thread, isOpen, onClose, onReport }: MenuProps) {
  const { id, itemId, you, other, isBlockedByYou } = thread;
  const isAdmin = useMe()?.isAdmin;
  const cardOf = useOwnCard();
  const block = useSend('POST /v1/blocks', {
    refresh: [
      'GET /v1/blocks',
      'GET /v1/deals',
      'GET /v1/offers/{offerId}',
      'GET /v1/threads',
      'GET /v1/threads/{threadId}/messages',
    ],
  });

  async function stop() {
    const isSure = await ask({
      title: `Block ${other.displayName}?`,
      text:
        'Neither of you can write or make offers any more. Open offers between you end. A hold stays. ' +
        'They are not told.',
      yes: 'Block',
      no: 'Cancel',
    });
    if (!isSure) return;
    const { answer } = await block.send({ body: { threadId: id } });
    if (answer === undefined) return;
    toast(`${other.displayName} is blocked.`);
    onClose();
  }
  return (
    <Sheet title={other.displayName} isOpen={isOpen} onClose={onClose}>
      <Refused by={block} />
      {itemId !== null && (
        <Button kind="second" href={you === 'buyer' ? `/items/${itemId}` : cardOf(itemId)}>
          Open the card
        </Button>
      )}
      <Button kind="second" onTap={onReport}>
        Report a message
      </Button>
      {!isBlockedByYou && (
        <Button kind="second" isBusy={block.isSending} onTap={stop} needsConnection>
          Block {other.displayName}
        </Button>
      )}
      {isAdmin && (
        <Button kind="second" href={`/admin/people/${other.handle}`}>
          Look at them as an admin
        </Button>
      )}
    </Sheet>
  );
}
