'use client';
import { certPage, cleanCertNumber, GRADERS, GRADES } from '@app/domain';

import { Field, Select } from '../../parts/Field.tsx';
import type { Fields } from './item-draft.ts';

type SlabFieldNames = 'grader' | 'certNumber' | 'grade' | 'serial';

interface SlabFieldsProps {
  value: Pick<Fields, SlabFieldNames>;
  onChange: (change: Partial<Fields>) => void;
  problems: (path: string) => string | undefined;
  /** What somebody else has saved meanwhile. */
  now?: (name: SlabFieldNames) => string | undefined;
}

const RAW = 'raw';

/** Whether it is in a slab, its number and grade, and the number of the copy. */
export function SlabFields({ value, onChange, problems, now = () => undefined }: SlabFieldsProps) {
  const { grader, certNumber, grade, serial } = value;
  const clean = grader === '' ? undefined : cleanCertNumber(grader, certNumber);
  return (
    <>
      <div className="two">
        <Select
          label="Is it graded?"
          value={grader === '' ? RAW : grader}
          onValue={(next) =>
            onChange({
              grader: next === RAW ? '' : next,
              grade: '',
              ...(next === RAW && { certNumber: '' }),
            })
          }
          options={[
            { value: RAW, label: 'No' },
            ...GRADERS.map((name) => ({ value: name, label: name })),
          ]}
          problem={problems('/slab/grader')}
          now={now('grader')}
        />
        {grader !== '' && (
          <Select
            label="Grade"
            empty="Choose the grade"
            value={grade}
            onValue={(next) => onChange({ grade: next })}
            options={GRADES[grader].map((one) => ({ value: one, label: one }))}
            problem={problems('/slab/grade')}
            now={now('grade')}
          />
        )}
      </div>
      {grader !== '' && (
        <div>
          <Field
            label="Number of the slab"
            hint="If you have it. You can leave it out"
            inputMode={grader === 'TAG' ? 'text' : 'numeric'}
            autoCapitalize="characters"
            maxLength={20}
            value={certNumber}
            onValue={(next) => onChange({ certNumber: next })}
            problem={problems('/slab/certNumber')}
            now={now('certNumber')}
          />
          {clean !== undefined && (
            <a
              className="grader-page"
              href={certPage(grader, clean)}
              target="_blank"
              rel="noopener noreferrer"
            >
              Look it up at {grader}
            </a>
          )}
        </div>
      )}
      <Field
        label="Serial number"
        hint="Such as 12/99. Empty when it has none"
        maxLength={20}
        value={serial}
        onValue={(next) => onChange({ serial: next })}
        problem={problems('/serial')}
        now={now('serial')}
      />
    </>
  );
}
