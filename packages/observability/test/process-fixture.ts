/** Run by process.test.ts as a process of its own. */
import {
  createLogger,
  exitOnFatalError,
  exitOnSignal,
  initErrorReporting,
  reportError,
} from '../src/index.ts';

const logger = createLogger({ service: 'fixture', level: 'info', rawErrorMessages: false });
initErrorReporting({
  dsn: process.env['FIXTURE_DSN'],
  service: 'worker',
  environment: 'test',
  release: 'abc123',
});
exitOnFatalError(logger);
setInterval(() => {}, 1_000); // like a server: does not end by itself

const secret = ['SEC', 'RET'].join(''); // joined, because error reports include source lines
const actions: Record<string, () => void> = {
  throw: () => {
    throw new Error(secret);
  },
  reject: () => {
    Promise.reject(new Error(secret)); // oxlint-disable-line typescript/no-floating-promises
  },
  report: () => {
    const cause = Object.assign(new Error(secret), { code: '23505', detail: secret });
    const error = Object.assign(
      new Error(`Failed query\nparams: at ${secret} (apt 3)`, { cause }),
      {
        params: [secret],
      },
    );
    reportError(error, { requestId: 'request-1', route: '/items/:id' });
    process.kill(process.pid, 'SIGTERM');
  },
  'stop fails': () => process.kill(process.pid, 'SIGTERM'),
  'stop hangs': () => process.kill(process.pid, 'SIGTERM'),
};

const action = process.argv[2] ?? '';
exitOnSignal({
  logger,
  deadlineMs: 300,
  stop: async () => {
    if (action === 'stop fails') throw new Error(secret);
    if (action === 'stop hangs') await new Promise(() => {});
  },
});
setImmediate(() => actions[action]?.());
