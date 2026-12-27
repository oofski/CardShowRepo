import { report } from './report.ts';

/** Starts something that nobody waits for, such as what a button does. A mistake in it is reported and not lost. */
export function run(work: () => unknown): void {
  (async () => {
    await work();
  })().catch(report);
}
