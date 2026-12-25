import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createLogger, REMOVED_MESSAGE } from '../src/index.ts';

function capture(rawErrorMessages: boolean) {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  const logger = createLogger({ service: 'test', level: 'trace', rawErrorMessages }, destination);
  return { logger, output: () => lines.join('') };
}

/** Shaped like the errors that drizzle and pg throw, which carry query values in several places. */
function databaseError(): Error {
  const cause = Object.assign(new Error('invalid input syntax: "SECRET-1"'), {
    code: '22P02',
    detail: 'Key (address)=(SECRET-2)',
    table: 'users',
  });
  return Object.assign(new Error('Failed query\nparams: SECRET-3', { cause }), {
    params: ['SECRET-4'],
  });
}

describe('createLogger', () => {
  it.each<[string, (logger: ReturnType<typeof createLogger>) => void]>([
    ['log.error(error)', (logger) => logger.error(databaseError())],
    ['log.error({ err })', (logger) => logger.error({ err: databaseError() })],
    ['log.error({ err }, message)', (logger) => logger.error({ err: databaseError() }, 'failed')],
    ['log.error(error, message)', (logger) => logger.error(databaseError(), 'failed')],
  ])('%s keeps the facts and drops everything that can hold user data', (_name, log) => {
    const { logger, output } = capture(false);
    log(logger);
    expect(output()).not.toContain('SECRET');
    expect(JSON.parse(output())).toMatchObject({
      service: 'test',
      err: {
        type: 'Error',
        message: REMOVED_MESSAGE,
        stack: expect.stringContaining('logger.test.ts') as string,
        causes: [{ code: '22P02', table: 'users', message: REMOVED_MESSAGE }],
      },
    });
  });

  it('drops a line of the message that looks like a stack frame', () => {
    const { logger, output } = capture(false);
    logger.error({
      err: new Error('Failed query\nparams: Meet me\n  at SECRET St apt 4, 10:30:15'),
    });
    expect(output()).not.toContain('SECRET');
    expect(output()).toContain('logger.test.ts');
  });

  it('keeps the messages of programming mistakes', () => {
    const { logger, output } = capture(false);
    logger.error({ err: new TypeError("Cannot read properties of undefined (reading 'id')") });
    expect(output()).toContain("reading 'id'");
  });

  it('shows the real message on a developer machine', () => {
    const { logger, output } = capture(true);
    logger.error({ err: databaseError() });
    expect(output()).toContain('invalid input syntax');
  });

  it('survives a thrown value that is not an error', () => {
    const { logger, output } = capture(false);
    logger.error({ err: 'SECRET' }, 'failed');
    logger.error({ err: null }, 'failed');
    expect(output()).not.toContain('SECRET');
    expect(output().match(/something other than an Error/g)).toHaveLength(2);
  });

  it('logs the route pattern of a request, not its URL, address or headers', () => {
    const { logger, output } = capture(false);
    logger.info({
      req: {
        method: 'GET',
        url: '/items/SECRET?token=SECRET',
        ip: 'SECRET',
        headers: { authorization: 'SECRET' },
        routeOptions: { url: '/items/:id' },
      },
    });
    expect(output()).not.toContain('SECRET');
    expect(JSON.parse(output())).toMatchObject({ req: { method: 'GET', route: '/items/:id' } });
  });
});
