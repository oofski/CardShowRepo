import type { ReactNode } from 'react';

import type { Answer } from '../api/call.ts';
import { Link } from '../router.tsx';
import { Icon } from './icons.tsx';

interface PersonLineProps {
  /** The rating is only there when the API gives one. */
  person: Partial<Pick<Answer<'GET /v1/listings/{itemId}'>['seller'], 'rating'>> & {
    handle: string;
    displayName: string;
  };
  /** To their page. */
  href?: string;
  /** A button at the end. */
  children?: ReactNode;
}

/** Two people can have the same name, but never the same handle, so it is always there. */
export function PersonLine({ person, href, children }: PersonLineProps) {
  const { handle, displayName, rating } = person;
  return (
    <div className="person">
      <div>
        {href === undefined ? <b>{displayName}</b> : <Link href={href}>{displayName}</Link>}
        <p className="muted">
          @{handle}
          {rating && (
            <span className="rating">
              <Icon name="star" />
              {rating.average} ({rating.count})
            </span>
          )}
        </p>
      </div>
      {children}
    </div>
  );
}
