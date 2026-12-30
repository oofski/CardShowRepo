import type { ReactNode } from 'react';

import { gradeText, type Nameable } from '../text/card-name.ts';

interface BadgeProps {
  /** Only what somebody has to notice has a ground. The colours say nothing that the word does not say. */
  kind?: 'plain' | 'grade' | 'good' | 'warn' | 'bad';
  children: ReactNode;
}

export function Badge({ kind = 'plain', children }: BadgeProps) {
  return <span className={`badge ${kind}`}>{children}</span>;
}

/** A listing or an item. */
export type Badged = Nameable & {
  card?: (Nameable['card'] & { isAutograph?: boolean | null; isRookie?: boolean | null }) | null;
};

/** The grade, and what makes the card special when somebody has said so. */
export function CardBadges({ of: { card, sealedProduct, slab } }: { of: Badged }) {
  const grade = sealedProduct ? 'Sealed' : (gradeText(slab) ?? 'Raw');
  return (
    <div className="badges">
      <Badge kind="grade">{grade}</Badge>
      {card?.isRookie && <Badge>RC</Badge>}
      {card?.isAutograph && <Badge>Auto</Badge>}
      {slab && !card && <Badge kind="warn">Name this card</Badge>}
    </div>
  );
}
