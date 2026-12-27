import { readSettings } from './settings.ts';

// A wrong setting has to stop the start, and not the first visitor. Next goes on when this throws, so end it here.
const read = readSettings(process.env);
if ('problems' in read) {
  const lines = read.problems.map((problem) => `  - ${problem}\n`).join('');
  process.stderr.write(`Invalid environment variables:\n${lines}`);
  process.exit(1);
}
