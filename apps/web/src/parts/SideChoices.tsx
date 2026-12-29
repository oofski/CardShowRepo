'use client';
import { chooseSide, useShop, useSide } from '../person.tsx';
import { go } from '../router.tsx';
import { firstPage, type Side } from '../side.ts';
import { Icon } from './icons.tsx';
import { toast } from './toast.tsx';

const CHOICES: { side: Side; label: string; hint: string; done: string }[] = [
  {
    side: 'buyer',
    label: 'I buy',
    hint: 'Find cards, follow them, make offers',
    done: 'You are buying now.',
  },
  {
    side: 'seller',
    label: 'I sell',
    hint: 'Photograph cards, inventory, tables, sales',
    done: 'You are selling now.',
  },
];

/** What is in <SideSheet>. It comes later, because the first page does without it. */
export function SideChoices({ onClose }: { onClose: () => void }) {
  const present = useSide();
  const hasShop = useShop() !== undefined;
  const change = (side: Side, done: string) => {
    onClose();
    if (side === present) return;
    chooseSide(side, hasShop);
    toast(done);
    go(firstPage(side, hasShop));
  };
  return (
    <>
      <div className="stack tight">
        {CHOICES.map(({ side, label, hint, done }) => (
          <button
            key={side}
            type="button"
            className="choice side-choice"
            aria-pressed={side === present}
            onClick={() => change(side, done)}
          >
            <span>
              <b>{label}</b>
              <span className="muted">{hint}</span>
            </span>
            {side === present && <Icon name="check" />}
          </button>
        ))}
      </div>
      <p className="muted">It is one account. You can switch at any time.</p>
    </>
  );
}
