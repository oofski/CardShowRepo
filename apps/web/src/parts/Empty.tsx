import type { ReactNode } from 'react';

/** Nothing is here, and what to do about it. `children`: a button or two. */
export function Empty({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p>{text}</p>
      {children}
    </div>
  );
}
