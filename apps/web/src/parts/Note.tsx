import type { ReactNode } from 'react';

import { Button } from './Button.tsx';
import { Icon, type IconName } from './icons.tsx';

const ICONS: Record<NoteProps['kind'], IconName> = {
  info: 'info',
  good: 'check',
  warn: 'warning',
  bad: 'warning',
};

interface NoteProps {
  kind: 'info' | 'good' | 'warn' | 'bad';
  text: ReactNode;
  action?: { label: string; href?: string; onTap?: () => unknown; isBusy?: boolean };
}

/** Something to know, where it belongs. It stays. A screen reader says it at once when it is new. */
export function Note({ kind, text, action }: NoteProps) {
  return (
    <div className={`note ${kind}`} role={kind === 'bad' ? 'alert' : 'status'}>
      <Icon name={ICONS[kind]} />
      <div>
        <p>{text}</p>
        {action && <Button {...action}>{action.label}</Button>}
      </div>
    </div>
  );
}
