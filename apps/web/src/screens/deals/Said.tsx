'use client';
import { TimeLeft } from '../../parts/TimeLeft.tsx';
import type { State } from '../../text/states.ts';

interface SaidProps {
  state: State;
  /** When it ends by itself. */
  until?: string | null | undefined;
  onEnd?: () => void;
}

/** How something is, at the top of its page. A screen reader hears when it changes. */
export function Said({ state: { text, next }, until, onEnd }: SaidProps) {
  return (
    <section className="panel stack tight">
      <p className="said" role="status">
        <b>{text}</b> {next}
      </p>
      {until && (
        <p className="muted">
          <TimeLeft until={until} {...(onEnd && { onEnd })} />
        </p>
      )}
    </section>
  );
}
