'use client';
import { type Grader, GRADES } from '@app/domain';

import { Button } from '../../parts/Button.tsx';
import { CardRow } from '../../parts/CardRow.tsx';
import { Chips } from '../../parts/Chips.tsx';
import { askingPrice, Price } from '../../parts/Price.tsx';
import type { Line } from '../stock/stock.ts';
import './capture.css';

/** Most slabs have one of the first grades. All others are in the list of the phone. */
const FEW = 5;

/** The grade with one tap. Nobody has to say it now, and we never guess. */
export function Grade({
  grader,
  grade,
  onGrade,
}: {
  grader: Grader;
  grade: string;
  onGrade: (grade: string) => void;
}) {
  const [first, others] = [GRADES[grader].slice(0, FEW), GRADES[grader].slice(FEW)];
  const isOther = others.includes(grade);
  return (
    <div className="grades">
      <Chips
        label="Grade"
        isWrapped
        chips={first.map((one) => ({
          label: one,
          isOn: one === grade,
          onTap: () => onGrade(one === grade ? '' : one),
        }))}
      />
      <select
        className="chip"
        aria-label="Another grade"
        data-on={isOther}
        value={isOther ? grade : ''}
        onChange={(event) => onGrade(event.target.value)}
      >
        <option value="">Other</option>
        {others.map((one) => (
          <option key={one}>{one}</option>
        ))}
      </select>
    </div>
  );
}

interface HaveItProps {
  line: Line;
  onSell: () => void;
  onAnyway: () => void;
}

/** The slab is in the inventory. Most of the time somebody wants to sell it then. */
export function HaveIt({ line, onSell, onAnyway }: HaveItProps) {
  const { ref, name, photo, cut, priceCents, sale } = line;
  return (
    <>
      <p>{sale ? 'You have just sold this one.' : 'You have this one.'}</p>
      <ul className="rows">
        <CardRow item={name} photo={photo} cut={cut} hasBadges>
          <Price price={askingPrice(priceCents)} />
        </CardRow>
      </ul>
      {!sale && (
        <Button kind="main" onTap={onSell}>
          Sold
        </Button>
      )}
      <div className="two">
        <Button href={'itemId' in ref ? `/inventory/${ref.itemId}` : `/inventory/${ref.addId}`}>
          Open it
        </Button>
        <Button onTap={onAnyway}>Add it again</Button>
      </div>
    </>
  );
}
