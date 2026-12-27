import { findProblems } from './settings.ts';

// A wrong setting has to stop the start, and not the first visitor.
const problems = findProblems();
if (problems.length > 0) {
  process.stderr.write(
    `Invalid environment variables:\n${problems.map((one) => `  - ${one}\n`).join('')}`,
  );
  process.exit(1);
}
