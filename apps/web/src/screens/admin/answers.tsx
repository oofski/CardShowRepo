'use client';
import './admin.css';

import type { AdminNotice } from '../../api/schema.ts';
import { useList } from '../../api/use-answer.ts';
import { Button } from '../../parts/Button.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { dayText } from '../../text/times.ts';
import { AboutPerson, YOURS } from './AboutPerson.tsx';
import { TakeBack } from './TakeBack.tsx';
import { REASON_NAMES } from './words.ts';

export const WHAT_WE_DID: Record<AdminNotice['kind'], string> = {
  item_removed: 'We have taken their card down',
  rating_removed: 'We have removed their rating',
  warning: 'We have warned them',
  suspended: 'We have locked their account',
};
/** What happens when we take it back. */
export const UNDONE: Record<AdminNotice['kind'], string> = {
  item_removed: 'The seller can show the card again. Until then only they see it.',
  rating_removed: 'Everyone sees the rating again, and it counts.',
  warning: 'The warning is gone.',
  suspended: 'Their account is open again.',
};

/** What people have answered to us, the oldest first. Each of them can do that once. */
export default function Answers() {
  const list = useList('GET /v1/admin/notices', {});
  const notices = list.data?.flatMap((page) => page.notices) ?? [];
  return (
    <Frame title="Answers" back="/admin">
      <div className="narrow stack">
        <Loaded by={list}>
          {() =>
            notices.length === 0 ? (
              <Empty text="No answer waits." />
            ) : (
              <>
                {notices.map((notice) => (
                  <OneAnswer key={notice.id} notice={notice} />
                ))}
                <More list={list} />
              </>
            )
          }
        </Loaded>
      </div>
    </Frame>
  );
}

function OneAnswer({ notice }: { notice: AdminNotice }) {
  const { id, kind, person, isYours } = notice;
  return (
    <article className="panel stack">
      <AboutPerson person={person} />
      <AboutNotice notice={notice} />
      {isYours ? (
        <p>{YOURS}</p>
      ) : (
        <div className="two">
          <TakeBack
            noticeId={id}
            kind={kind}
            handle={person.handle}
            act="Keep it"
            effect="It stays as it is. They cannot answer again."
            isKept
          />
          <TakeBack
            noticeId={id}
            kind={kind}
            handle={person.handle}
            act="Take it back"
            effect={UNDONE[kind]}
          />
        </div>
      )}
    </article>
  );
}

/** What we have done to somebody and why, what they say to it, and what to open to understand it. */
export function AboutNotice({ notice }: { notice: AdminNotice }) {
  const { kind, reason, note, item, rating, reportId, createdAt, sentBy, answer } = notice;
  return (
    <div className="stack tight">
      <p>
        <b>{WHAT_WE_DID[kind]}.</b> {REASON_NAMES[reason]}
      </p>
      {item && <p>{item.title}</p>}
      {rating && (
        <p className="admin-typed">
          {rating.stars} of 5 stars{rating.comment !== null && `: ${rating.comment}`}
        </p>
      )}
      {note !== null && <p className="admin-typed">{note}</p>}
      <p className="muted">
        By @{sentBy.handle} on {dayText(createdAt)}
      </p>
      {answer && (
        <div>
          <p className="muted">They answered on {dayText(answer.at)}:</p>
          <p className="admin-typed">{answer.text}</p>
        </div>
      )}
      {item && !notice.isYours && <Button href={`/admin/items/${item.id}`}>Open the card</Button>}
      {reportId !== null && <Button href={`/admin/reports/${reportId}`}>Open the report</Button>}
    </div>
  );
}
