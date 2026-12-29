import type { Grader } from '@app/domain';

import type { CertAnswer, GraderProvider } from '../graders.ts';

/** down: no clear answer. silent: none at all, until whoever has asked gives up. deaf: also not then. */
export type FakeCert = CertAnswer | 'down' | 'silent' | 'deaf';

export interface FakeGrader {
  provider: GraderProvider;
  /** The numbers that it was asked for, the first one first. */
  asked: string[];
  /** What it says about a number from now on. It knows no other number. */
  say: (certNumber: string, answer: FakeCert) => void;
}

/** Stands in for a grader. All that it says is invented. */
export function createFakeGrader(grader: Grader): FakeGrader {
  const answers = new Map<string, FakeCert>();
  const asked: string[] = [];
  return {
    asked,
    say: (certNumber, answer) => void answers.set(certNumber, answer),
    provider: {
      grader,
      async lookUp(certNumber, signal) {
        asked.push(certNumber);
        const answer = answers.get(certNumber) ?? { status: 'not_found', record: null };
        if (answer === 'down') throw new Error('The grader is down');
        if (answer === 'deaf') return new Promise(() => {});
        if (answer !== 'silent') return answer;
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('Given up')), { once: true });
        });
      },
    },
  };
}
