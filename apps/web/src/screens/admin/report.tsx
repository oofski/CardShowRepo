'use client';
import './admin.css';

import { useState } from 'react';

import type { AdminCase, AdminRating } from '../../api/schema.ts';
import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Note } from '../../parts/Note.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { Sheet } from '../../parts/Sheet.tsx';
import { toast } from '../../parts/toast.tsx';
import { dayText, timeText } from '../../text/times.ts';
import { AboutItem, Taken } from './AboutItem.tsx';
import { AboutPerson } from './AboutPerson.tsx';
import { Conversation } from './Conversation.tsx';
import { DECIDED_ABOUT, useRemovalEffect } from './item.tsx';
import { ReportList } from './ReportList.tsx';
import { TakeBack } from './TakeBack.tsx';
import { TellForm, type Words } from './Tell.tsx';

/** Everything about one reported thing, and what an admin can do about it. The API writes down who has looked. */
export default function Report({ id }: { id: string }) {
  const found = useAnswer('GET /v1/admin/reports/{reportId}', { path: { reportId: id } });
  return (
    <Frame title="Report" back="/admin/reports">
      <div className="narrow stack">
        <Loaded by={found} shapes="page">
          {(one) => (
            <>
              <section className="panel stack tight">
                <p className="muted">It is about</p>
                <AboutPerson person={one.about} />
              </section>
              <Thing one={one} onBroken={found.reload} />
              {one.subject === 'message' && one.decisions.length > 0 && (
                <Conversation reportId={id} />
              )}
              <ReportList reports={one.reports} subject={one.subject} />
              {one.decisions.length > 0 && <Decide reportId={id} one={one} />}
            </>
          )}
        </Loaded>
      </div>
    </Frame>
  );
}

/** The thing as it is now. */
function Thing({
  one: { now, sameCert, about },
  onBroken,
}: {
  one: AdminCase;
  onBroken: () => void;
}) {
  if (now === null) return <Note kind="info" text="The seller has deleted this card." />;
  switch (now.subject) {
    case 'item':
      return (
        <>
          <AboutItem item={now} sameCert={sameCert} onBroken={onBroken} />
          <Button href={`/admin/items/${now.id}`}>Open the page of this card</Button>
        </>
      );
    case 'message':
      return (
        <section className="panel stack tight">
          <h2>The message</h2>
          <p className="admin-typed">{now.body}</p>
          <p className="muted">
            From the {now.from}, {timeText(now.sentAt)}, about {now.about}
          </p>
        </section>
      );
    case 'person':
      return <p>With us since {dayText(now.createdAt)}.</p>;
    case 'rating':
      return <AboutRating rating={now} writer={about.handle} />;
  }
}

/** `writer`: who reads what we decide about it. */
function AboutRating({ rating, writer }: { rating: AdminRating; writer: string }) {
  const { stars, comment, about, visibleAt, removal } = rating;
  return (
    <section className="panel stack tight">
      <h2>{stars} of 5 stars</h2>
      {comment !== null && <p className="admin-typed">{comment}</p>}
      <p className="muted">
        About {about.displayName} @{about.handle}, {dayText(visibleAt)}
      </p>
      {removal && (
        <>
          <Taken removal={removal} />
          <TakeBack
            noticeId={removal.noticeId}
            kind="rating_removed"
            handle={writer}
            act="Show it again"
            effect="Everyone sees the rating again, and it counts."
          />
        </>
      )}
    </section>
  );
}

const DECISION = 'POST /v1/admin/reports/{reportId}/decision';
type Decision = AdminCase['decisions'][number];
const ACTS: Record<Decision, string> = {
  none: 'Nothing to do',
  remove: 'Take it down',
  warn: 'Warn them',
  suspend: 'Lock the account',
};
export const LOCK_EFFECT =
  'They and their team are locked out at once, and nobody sees their cards. Their sales go on. They can still read this message, and answer it.';

type Act = Exclude<Decision, 'none'>;

/** Only what stands on this page. One that has come in meanwhile stays open, because nobody has read it. */
const openIds = ({ reports }: AdminCase): string[] =>
  reports.filter(({ decision }) => decision === null).map(({ id }) => id);

function Decide({ reportId, one }: { reportId: string; one: AdminCase }) {
  const [open, setOpen] = useState<Act>();
  const closing = useSend(DECISION, { refresh: DECIDED_ABOUT });

  async function closeIt() {
    const isSure = await ask({
      title: 'Close it without doing anything?',
      text: 'Nobody hears of it. Whoever has reported it can report it again.',
      yes: 'Close it',
      no: 'Go back',
    });
    if (!isSure) return;
    const { error } = await closing.send({
      path: { reportId },
      body: { reportIds: openIds(one), decision: 'none' },
    });
    if (error === undefined) toast('The report is closed.');
  }
  return (
    <section className="stack tight">
      <h2>What do we do?</h2>
      <Refused by={closing} />
      {one.decisions.map((decision) => (
        <Button
          key={decision}
          kind="second"
          needsConnection
          isBusy={closing.isSending}
          onTap={() => (decision === 'none' ? closeIt() : setOpen(decision))}
        >
          {ACTS[decision]}
        </Button>
      ))}
      <Sheet
        title={open ? ACTS[open] : ''}
        isOpen={open !== undefined}
        onClose={() => setOpen(undefined)}
      >
        {open && (
          <ActForm reportId={reportId} one={one} act={open} onDone={() => setOpen(undefined)} />
        )}
      </Sheet>
    </section>
  );
}

interface ActFormProps {
  reportId: string;
  one: AdminCase;
  act: Act;
  onDone: () => void;
}

function ActForm({ reportId, one, act, onDone }: ActFormProps) {
  const decide = useSend(DECISION, { refresh: DECIDED_ABOUT });
  const removal = useRemovalEffect();
  const { subject, about, now } = one;
  const isRating = subject === 'rating';
  const effects = {
    remove: isRating ? 'Nobody sees the rating any more, and it does not count.' : removal,
    warn: 'They only get this message. Nothing else happens.',
    suspend: LOCK_EFFECT,
  };
  const isDone = {
    remove: now !== null && 'removal' in now && now.removal !== null,
    warn: false,
    suspend: about.status === 'suspended',
  };
  const kinds = {
    remove: isRating ? 'rating_removed' : 'item_removed',
    warn: 'warning',
    suspend: 'suspended',
  } as const;

  async function send(words: Words) {
    const { error } = await decide.send({
      path: { reportId },
      body: { reportIds: openIds(one), decision: act, ...words },
    });
    if (error !== undefined) return;
    toast('Done. The report is closed.');
    onDone();
  }
  return (
    <TellForm
      act={ACTS[act]}
      effect={effects[act]}
      kind={kinds[act]}
      subject={subject}
      handle={about.handle}
      isUnread={isDone[act]}
      by={decide}
      onSend={send}
    />
  );
}
