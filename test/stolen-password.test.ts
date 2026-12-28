import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { Client } from 'pg';
import { expect, inject, it } from 'vitest';

async function connect(user?: string, password?: string): Promise<Client> {
  const url = new URL(inject('databaseServerUrl'));
  if (user !== undefined) url.username = user;
  if (password !== undefined) url.password = password;
  const client = new Client({ connectionString: url.href });
  client.on('error', () => undefined); // it is thrown out
  await client.connect();
  return client;
}

it('the SQL of the RUNBOOK throws out whoever is connected with a stolen password', async () => {
  const runbook = await readFile(new URL('../docs/RUNBOOK.md', import.meta.url), 'utf8');
  const [, page = ''] = runbook.split('\n## A key got out\n');
  const [, sql = ''] = /```sql\n(.*?)```/s.exec(page.split('\n## ')[0] ?? '') ?? [];
  expect(sql).toContain(`usename = 'postgres'`);
  // All tests share this server, so the one who is robbed is somebody else.
  const role = `robbed_${randomBytes(8).toString('hex')}`;
  const owner = await connect();
  await owner.query(`create role ${role} login password 'stolen'`);

  let isIn = false;
  let isOver = false;
  // It comes back at once, as any program with a pool does, until the password is refused.
  const steal = async () => {
    for (;;) {
      const client = await connect(role, 'stolen');
      isIn = true;
      try {
        while (!isOver) await client.query('select 1');
        return 'still in';
      } catch {
        // Thrown out.
      } finally {
        await client.end();
      }
    }
  };
  const thief = steal().catch((error: unknown) => error);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect.poll(() => isIn).toBe(true);
    // As the page says, the new password is saved before. Else there is time to come back.
    await owner.query(`alter role ${role} password 'fresh'`);
    await owner.query(sql.replaceAll('postgres', role));
    // Postgres ends a connection a moment after it was told to. Until then one more question can get its answer.
    timer = setTimeout(() => (isOver = true), 5_000);
    expect(await thief).toMatchObject({ code: '28P01' });
    await (await connect(role, 'fresh')).end();
  } finally {
    clearTimeout(timer);
    isOver = true;
    await thief;
    await owner.query(`drop role ${role}`);
    await owner.end();
  }
});
