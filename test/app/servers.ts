import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';

import { checkBuild, type Site, type Sites } from './web.ts';

/**
 * Starts everything once for a run (host.ts), and gives the function that ends it. `npm run app:build` comes first.
 *
 * Several runs at the same time are fine, also of the same copy: each has databases, ports and people of its own.
 */
export default async function setUp(): Promise<() => Promise<void>> {
  if (typeof Temporal === 'undefined') {
    throw new Error(`The API needs the Node of .node-version, and this is ${process.version}`);
  }
  await checkBuild();
  const children: ChildProcess[] = [];
  const stop = async () => {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const ended = once(child, 'exit');
        if (child.connected) child.disconnect(); // also what happens when this process is killed
        await ended;
      }),
    );
  };
  const start = async (payments: 'off' | 'on'): Promise<Site> => {
    const child = fork(`${import.meta.dirname}/host.ts`, {
      // Nothing of our own settings, so that it can never reach another database or a real service.
      env: {
        PATH: process.env['PATH'],
        PAYMENTS: payments,
        ...Object.fromEntries(
          ['TEST_DATABASE_URL', 'AUTH_URL', 'STORAGE_URL']
            .filter((name) => process.env[name] !== undefined)
            .map((name) => [name, process.env[name]]),
        ),
      },
      execArgv: [],
    });
    children.push(child);
    const [first] = (await Promise.race([once(child, 'message'), once(child, 'exit')])) as [
      Site | number | null,
    ];
    if (first === null || typeof first === 'number') throw new Error('The servers did not start');
    return first;
  };
  // Not Promise.all: when one fails, the other one has to be known before it can be ended.
  const [off, on] = await Promise.allSettled([start('off'), start('on')]);
  if (off.status === 'rejected' || on.status === 'rejected') {
    await stop();
    throw new Error('The servers for the tests did not start. The reason is above.');
  }
  const sites: Sites = { off: off.value, on: on.value };
  process.env['APP_SITES'] = JSON.stringify(sites); // the tests run in processes of their own
  return stop;
}
