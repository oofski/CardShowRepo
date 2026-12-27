'use client';
import type { AdminNotice } from '../../api/schema.ts';
import { useList } from '../../api/use-answer.ts';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { AboutNotice, UNDONE } from './AboutNotice.tsx';
import { AboutPerson, YOURS } from './AboutPerson.tsx';
import { TakeBack } from './TakeBack.tsx';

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
