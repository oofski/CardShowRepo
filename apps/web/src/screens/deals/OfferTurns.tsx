import { now } from '../../api/clock.ts';
import type { Offer } from '../../api/schema.ts';
import { amountText } from '../../text/states.ts';
import { timeText } from '../../text/times.ts';

/** The way to the present amount. */
export function OfferTurns({ turns }: { turns: readonly Offer[] }) {
  return (
    <section className="panel">
      <h2>So far</h2>
      <dl className="facts">
        {turns.map((turn) => {
          const { you, madeBy, other } = turn;
          const who = madeBy === you ? 'You' : you === 'buyer' ? 'They' : other.displayName;
          return (
            <div key={turn.id}>
              <dt>
                {who} {madeBy === 'buyer' ? 'offered' : 'asked'}, {timeText(turn.createdAt, now())}
              </dt>
              <dd>{amountText(turn)}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
