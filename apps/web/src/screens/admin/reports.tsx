'use client';
import type { ReportCase } from '../../api/schema.ts';
import { useList } from '../../api/use-answer.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { timeText } from '../../text/times.ts';
import { YOURS } from './AboutPerson.tsx';
import { REASON_NAMES, SUBJECT_NAMES } from './words.ts';

/** Each thing that somebody has reported, the oldest first. */
export default function Reports() {
  const list = useList('GET /v1/admin/reports', {});
  const cases = list.data?.flatMap((page) => page.cases) ?? [];
  return (
    <Frame title="Reports" back="/admin">
      <div className="narrow stack">
        <Loaded by={list}>
          {() =>
            cases.length === 0 ? (
              <Empty text="No report waits." />
            ) : (
              <>
                <ul className="rows">
                  {cases.map((one) => (
                    <OneCase key={one.reportId} one={one} />
                  ))}
                </ul>
                <More list={list} />
              </>
            )
          }
        </Loaded>
      </div>
    </Frame>
  );
}

function OneCase({ one }: { one: ReportCase }) {
  const { reportId, subject, title, about, reasons, people, foundByUs, since, isYours } = one;
  const by = [
    foundByUs && 'our own check',
    people > 0 && `${people} ${people === 1 ? 'person' : 'people'}`,
  ];
  return (
    <CardRow
      item={title ?? SUBJECT_NAMES[subject]}
      {...(!isYours && { href: `/admin/reports/${reportId}` })}
    >
      {isYours ? (
        <span>{YOURS}</span>
      ) : (
        <span>{reasons.map((reason) => REASON_NAMES[reason]).join(', ')}</span>
      )}
      <span className="muted">
        About {about.displayName} @{about.handle}
      </span>
      <span className="muted">
        By {by.filter(Boolean).join(' and ')}, since {timeText(since)}
      </span>
    </CardRow>
  );
}
