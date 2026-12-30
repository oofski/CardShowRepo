'use client';
import { useState } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { useSend } from '../../api/use-send.ts';
import { countUnsent } from '../../leave.ts';
import { useWaiting } from '../../offline/waiting.ts';
import { ask } from '../../parts/ask.tsx';
import { Button } from '../../parts/Button.tsx';
import { Loaded } from '../../parts/Loaded.tsx';
import { Refused } from '../../parts/Refused.tsx';
import { usePayments } from '../../person.tsx';
import { useServices } from '../../services.tsx';
import type { Side } from '../../side.ts';
import { mayGo, startTesting } from '../../start-testing.ts';
import { hasUnsaved } from '../../unsaved.ts';
import { type Testing, write } from '../../world.ts';

/** From this moment it counts for 12 hours, by the clock of this phone. */
const startNow = (next: Omit<Testing, 'since'>) =>
  startTesting({ ...next, since: Date.now() }, write);

/** The way into the test world (docs/DECISIONS.md, D73). From then on the bar at the top of each page leads on. */
export function TestingMode() {
  const { auth } = useServices();
  const mode = useAnswer('GET /v1/admin/testing', {});
  const start = useSend('POST /v1/admin/testing');
  const [side, setSide] = useState<Side>();
  /** While nobody can pay online, no page says a word about it. */
  const missing = usePayments() ? 'Paying, shipping, bids and reports to us' : 'Reports to us';
  const unsent = useWaiting().filter(({ state }) => state !== 'done');

  const be = async (next: Side) => {
    if (!(await mayGo({ ask, hasUnsaved }))) return;
    setSide(next);
    const { answer } = await start.send({});
    const by = auth.read()?.userId;
    if (answer === undefined || by === undefined) {
      setSide(undefined);
      return;
    }
    const { buyer, seller } = answer;
    const ids = { buyer: buyer.id, seller: seller.id, buyerEmail: buyer.email };
    try {
      startNow({ by, side: next, ...ids }); // the button stays busy until the next page is there
    } catch (error) {
      setSide(undefined); // this phone has no room for the few letters
      throw error;
    }
  };

  return (
    <Loaded by={mode}>
      {({ isOn }) =>
        isOn ? (
          <div className="stack dash-testing">
            <p>Try the app as a test buyer or a test seller. No customer sees what you do there.</p>
            <div className="two">
              {(['buyer', 'seller'] as const).map((one) => (
                <Button
                  key={one}
                  kind="second"
                  needsConnection
                  isBusy={side === one}
                  onTap={() => side === undefined && be(one)}
                >
                  Be a {one}
                </Button>
              ))}
            </div>
            <div role="status">
              {side !== undefined && <p className="dash-making">Making your test shop.</p>}
            </div>
            <Refused by={start} />
            {unsent.length > 0 && (
              <p>
                {countUnsent(unsent)} not sent yet. {unsent.length === 1 ? 'It goes' : 'They go'}{' '}
                out when you stop testing.
              </p>
            )}
            <p className="muted">
              Your team shares one test world. It has only a few example cards. Type in any other
              card yourself. {missing} are not in it yet. The website and its waitlist stay the real
              ones. On a second phone or computer you can be the other one at the same time.
            </p>
          </div>
        ) : (
          <p>Testing mode is not switched on yet.</p>
        )
      }
    </Loaded>
  );
}
