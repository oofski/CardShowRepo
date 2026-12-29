'use client';
import { cleanCertNumber, cleanUpc, type Grader, GRADERS } from '@app/domain';
import { useState } from 'react';

import { ApiError } from '../../api/call.ts';
import { refusalText } from '../../api/refusals.ts';
import type { Scanned } from '../../capture/accept.ts';
import { Button } from '../../parts/Button.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { Field } from '../../parts/Field.tsx';
import { Form } from '../../parts/Form.tsx';

interface TypeNumberProps {
  what: Scanned['what'];
  grader: Grader | undefined;
  onGrader: (grader: Grader) => void;
  onDone: (scanned: Scanned) => void;
}

/** For a code that the camera does not read. */
export function TypeNumber({ what, grader, onGrader, onDone }: TypeNumberProps) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<{ text: string }>();
  const isSlab = what === 'slab';
  function send(): void {
    if (isSlab && grader === undefined) {
      setProblem({ text: wordsOf('grader_required') });
      return;
    }
    const certNumber = grader && cleanCertNumber(grader, text);
    const upc = cleanUpc(text);
    if (isSlab && grader && certNumber !== undefined) onDone({ what: 'slab', grader, certNumber });
    else if (!isSlab && upc !== undefined) onDone({ what: 'box', upc });
    else setProblem({ text: wordsOf(isSlab ? 'not_a_cert' : 'not_a_upc') });
  }
  return (
    <Form onSend={send} error={problem}>
      {isSlab && (
        <div className="stack tight">
          <p className="legend">Who graded it?</p>
          <Graders all={GRADERS} chosen={grader} onChoose={onGrader} />
        </div>
      )}
      <Field
        label={isSlab ? 'Certificate number' : 'Digits below the barcode'}
        hint={isSlab ? 'It is on the label' : undefined}
        // Some numbers begin with a letter.
        inputMode={isSlab && grader === 'TAG' ? 'text' : 'numeric'}
        autoCapitalize="characters"
        isRequired
        maxLength={30}
        value={text}
        onValue={(next) => {
          setText(next);
          setProblem(undefined);
        }}
        problem={problem?.text}
      />
      <Button kind="main" isSubmit>
        Go on
      </Button>
    </Form>
  );
}

/** The words that the whole app has for it. */
function wordsOf(code: string): string {
  const route = 'POST /v1/scan/cert';
  return refusalText(route, new ApiError(route, 400, { code })).text;
}

export function Graders({
  all,
  chosen,
  onChoose,
}: {
  all: readonly Grader[];
  chosen?: Grader | undefined;
  onChoose: (grader: Grader) => void;
}) {
  return (
    <Chips
      label="Who graded it?"
      isWrapped
      chips={all.map((grader) => ({
        label: grader,
        isOn: grader === chosen,
        onTap: () => onChoose(grader),
      }))}
    />
  );
}
