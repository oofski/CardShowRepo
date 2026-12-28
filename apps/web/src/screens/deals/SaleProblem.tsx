import type { SaleDetail } from '../../api/schema.ts';
import { answerText, decisionText, problemWords } from '../../text/states.ts';
import { Evidence } from './Evidence.tsx';

/** What both sides have said about a problem, and how it ended. Every note is only ever text. */
export function SaleProblem({ sale }: { sale: SaleDetail }) {
  const { id, dispute, you, photos, actions } = sale;
  // About a case of ours nobody reads more than that there is one.
  if (dispute === null || dispute.reason === 'check') return null;
  const { reason, note, answer, answerNote, decision, decisionNote } = dispute;
  const said = [
    [you === 'buyer' ? 'You' : 'The buyer', `${problemWords(reason)}.`, note],
    ['Answer', answer && answerText(answer, you), answerNote],
    ['In the end', decision && decisionText(decision, you), decisionNote],
  ] as const;
  return (
    <section className="panel stack">
      <h2>The problem</h2>
      {said.map(
        ([who, text, words]) =>
          text !== null && (
            <div key={who}>
              <p className="muted">{who}</p>
              <p>{text}</p>
              {words !== null && <p className="quote">{words}</p>}
            </div>
          ),
      )}
      <Evidence saleId={id} photos={photos} canAdd={actions.includes('add_photo')} />
    </section>
  );
}
