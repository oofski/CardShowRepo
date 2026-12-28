import type { ReactNode } from 'react';

import { Badge } from '../../parts/Badge.tsx';
import { PersonLine } from '../../parts/PersonLine.tsx';
import refusals from '../../text/refusals.json';

interface AboutPersonProps {
  person: { handle: string; displayName: string; status?: 'active' | 'suspended' };
  children?: ReactNode;
}

/** Somebody, with the way to their page for admins. */
export function AboutPerson({ person, children }: AboutPersonProps) {
  return (
    <PersonLine person={person} href={`/admin/people/${person.handle}`}>
      {person.status === 'suspended' && <Badge kind="bad">Locked</Badge>}
      {children}
    </PersonLine>
  );
}

/** Nobody decides about their own case. The page offers nothing then, and says why. */
export const YOURS = refusals.codes.own_case.text;
