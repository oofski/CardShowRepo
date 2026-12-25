// Starts child processes for dev.mjs and makes sure that none of them outlives it.
import { spawn, spawnSync } from 'node:child_process';

const windows = process.platform === 'win32';
/** On Windows only Ctrl-C can ask a process to stop. kill() always ends it at once. */
const GRACE_MS = windows ? 2_000 : 10_000;

const running = new Set();
let stoppingSince = 0;
let killed = false;

export const isStopping = () => stoppingSince > 0;

/** child.done resolves to { code, signal } or { error }. It never rejects. */
export function start(command, args, options) {
  // A process group of its own, so that Ctrl-C reaches only npm and this script, which then stops the
  // child once and in order.
  const child = spawn(command, args, { detached: !windows, ...options });
  running.add(child);
  child.done = new Promise((resolve) => {
    child.once('error', (error) => {
      running.delete(child);
      resolve({ error });
    });
    child.once('exit', () => killTree(child)); // whatever the child started itself
    child.once('close', (code, signal) => {
      running.delete(child);
      resolve({ code, signal });
    });
  });
  return child;
}

function killTree(child) {
  if (!child.pid) return;
  if (windows) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

function killAll() {
  killed = true;
  for (const child of running) killTree(child);
}

// Also when dev.mjs crashes, for example because the program that reads its output has ended.
process.on('exit', killAll);

/** Asks every child to stop, and kills those that do not. Returns false if it had to kill any. */
export async function stopAll() {
  stoppingSince ||= Date.now();
  // Only the child itself, not its group: `node --watch` passes the signal on to the service.
  if (!windows) for (const child of running) child.kill('SIGTERM');
  const timer = setTimeout(killAll, GRACE_MS);
  await Promise.all([...running].map((child) => child.done));
  clearTimeout(timer);
  return !killed;
}

/** Stops everything and exits on Ctrl-C, on SIGTERM, and when npm itself is killed. */
export function exitOnSignals(say) {
  const onStopRequest = (reason) => {
    if (!isStopping()) {
      say(`${reason}: stopping`);
      stopAll().then(
        (clean) => process.exit(clean ? 0 : 1),
        () => process.exit(1),
      );
    } else if (Date.now() - stoppingSince > 1_000) {
      killAll(); // a second Ctrl-C. An earlier repeat is npm passing the first one on.
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => onStopRequest(signal));
  }

  // `kill <npm>` ends only the shell between npm and this script, and nothing passes the signal on.
  if (windows) return;
  const parent = process.ppid;
  const timer = setInterval(() => {
    if (process.ppid !== parent && !isStopping()) onStopRequest('npm is gone');
  }, 500);
  timer.unref();
}
