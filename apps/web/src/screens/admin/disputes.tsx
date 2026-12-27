'use client';
import { useList } from '../../api/use-answer.ts';
import { CardRow } from '../../parts/CardRow.tsx';
import { Empty } from '../../parts/Empty.tsx';
import { Frame } from '../../parts/Frame.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { More } from '../../parts/More.tsx';
import { money } from '../../text/money.ts';
import { timeText } from '../../text/times.ts';
import { ANSWERS, PROBLEMS } from './words.ts';

/** Sales in which the two sides do not agree, or nobody has answered. Nothing else ends them. */
export default function Disputes() {
  const list = useList('GET /v1/admin/disputes', {});
  const disputes = list.data?.flatMap((page) => page.disputes) ?? [];
  return (
    <Frame title="Problems with sales" back="/admin">
      <div className="narrow stack">
        <Loaded by={list}>
          {() =>
            disputes.length === 0 ? (
              <Empty text="No problem waits." />
            ) : (
              <>
                <ul className="rows">
                  {disputes.map((one) => (
                    <CardRow
                      key={one.id}
                      item={one.title ?? 'A slab without a name'}
                      href={`/admin/disputes/${one.id}`}
                    >
                      <span>
                        {PROBLEMS[one.reason]}. {one.answer && ANSWERS[one.answer]}
                      </span>
                      <b>{money(one.priceCents)}</b>
                      <span className="muted">
                        @{one.buyer.handle} bought it from @{one.seller.handle}
                      </span>
                      <span className="muted">Since {timeText(one.openedAt)}</span>
                    </CardRow>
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
