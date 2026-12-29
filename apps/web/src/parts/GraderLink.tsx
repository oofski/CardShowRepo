'use client';
import { certPage, type Grader } from '@app/domain';

import { Button } from './Button.tsx';
import { toast } from './toast.tsx';

interface GraderLinkProps {
  grader: Grader;
  /** As cleanCertNumber() gives it. */
  certNumber: string;
}

/** To what the grader says about a slab. SGC has no page for each of them, only a form that asks for the number. */
export function GraderLink({ grader, certNumber }: GraderLinkProps) {
  const copy = async () => {
    await navigator.clipboard.writeText(certNumber);
    toast('The number is copied.');
  };
  const link = (
    <a
      className="out"
      href={certPage(grader, certNumber)}
      target="_blank"
      rel="noopener noreferrer"
    >
      Look it up at {grader}
    </a>
  );
  if (grader !== 'SGC') return link;
  return (
    <div>
      <div>{link}</div>
      <Button icon="copy" onTap={copy}>
        Copy the number
      </Button>
      <p className="hint">SGC asks for the number on its page.</p>
    </div>
  );
}
