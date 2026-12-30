'use client';
import type { ReactNode } from 'react';

interface TitleProps {
  /** The page begins with it, and a screen reader too. */
  isFirst: boolean;
  /** At the right end of its line: the way to all of it. */
  end?: ReactNode;
  /** One quiet sentence below it. */
  below?: ReactNode;
  children: ReactNode;
}

/** The heading of a part of Home. On a computer it stands in the free corner above the smaller cards. */
export const Title = ({ isFirst, end, below, children }: TitleProps) => (
  <div className="home-title">
    {isFirst ? <h1 tabIndex={-1}>{children}</h1> : <h2>{children}</h2>}
    {end}
    {below !== undefined && <p className="muted">{below}</p>}
  </div>
);
