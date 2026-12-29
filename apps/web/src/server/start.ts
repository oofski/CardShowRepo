import {
  drawFewAtOnce,
  endSilentConnections,
  letGoAtTheEnd,
  packFewAtOnce,
} from './connections.ts';
import { readConfig } from './settings.ts';

// A wrong setting or half a legal text has to stop the start, and not the first visitor. Next goes on when this throws, so
// end it here.
const read = readConfig();
if ('problems' in read) {
  const lines = read.problems.map((problem) => `  - ${problem}\n`).join('');
  process.stderr.write(`Invalid environment variables or texts:\n${lines}`);
  process.exit(1);
}
endSilentConnections();
packFewAtOnce();
drawFewAtOnce();
letGoAtTheEnd();
