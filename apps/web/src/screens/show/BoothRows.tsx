'use client';
import type { CSSProperties } from 'react';

import { useAnswer } from '../../api/use-answer.ts';
import { Icon } from '../../parts/icons.tsx';
import { useMe } from '../../person.tsx';
import { Link } from '../../router.tsx';
import { countText } from '../browse/filters.ts';
import { BoothNumber } from './BoothNumber.tsx';
import type { Booth } from './walk.ts';

/** All booths, by number: on a computer in three columns, each of them read from the top to the bottom. */
export function BoothRows({ booths }: { booths: readonly Booth[] }) {
  const isIn = useMe() !== undefined;
  const { data } = useAnswer('GET /v1/follows/ids', isIn ? {} : 'skip');
  const followed = new Set(data?.follows.flatMap(({ sellerHandle }) => sellerHandle ?? []));
  const style = { '--rows': Math.ceil(booths.length / 3) } as CSSProperties;
  return (
    <ul className="show-booths" style={style}>
      {booths.map(({ id, tableNumber, seller, itemCount }) => (
        <li key={id}>
          <Link href={`/booths/${id}`}>
            <BoothNumber tableNumber={tableNumber} />
            <span className="show-shop">
              <b>{seller.displayName}</b>
              {followed.has(seller.handle) && (
                <span className="show-followed">
                  <Icon name="heart" />
                  <span className="sr"> You follow it</span>
                </span>
              )}
              {tableNumber === null && <span className="muted">Booth not known yet</span>}
            </span>{' '}
            <span className="muted">{countText({ count: itemCount, isMore: false })}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
