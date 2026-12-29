import { connect, createServer } from 'node:net';

/** An error as Postgres sends it to somebody who wants to sign in. */
function refusal(code: string, message: string): Buffer {
  const fields = Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${message}\0\0`);
  const head = Buffer.from('E....');
  head.writeInt32BE(fields.length + 4, 1);
  return Buffer.concat([head, fields]);
}

/**
 * Stands in front of Postgres and does what the pooler of Supabase does: after five wrong passwords it lets nobody in for
 * a while, also with the right one. The words are those of Supavisor 2.10.6.
 */
export async function startPooler(port: number, postgresPort: number, lockedMs: number) {
  let wrong = 0;
  let lockedUntil = 0;
  let locks = 0;
  const server = createServer((client) => {
    if (Date.now() < lockedUntil) {
      const words = 'too many authentication failures, new connections are temporarily blocked';
      client.once('data', () => client.end(refusal('XX000', `(ECIRCUITBREAKER) ${words}`)));
      client.on('error', () => client.destroy());
      return;
    }
    const postgres = connect(postgresPort, '127.0.0.1');
    postgres.on('data', (data) => {
      if (!data.includes('C28P01\0')) return;
      wrong += 1;
      if (wrong % 5 > 0) return;
      lockedUntil = Date.now() + lockedMs;
      locks += 1;
    });
    client.pipe(postgres).pipe(client);
    client.on('error', () => postgres.destroy());
    postgres.on('error', () => client.destroy());
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const address = server.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : port,
    /** How often it has locked. */
    locks: () => locks,
    stop: () => server.close(),
  };
}
