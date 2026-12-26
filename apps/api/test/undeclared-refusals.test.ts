import { expect, it } from 'vitest';

import { buildBareApp } from './bare-app.ts';
import { UndeclaredRefusals } from './undeclared-refusals.ts';

it('finds a refusal that the document of the API does not name', async () => {
  const { app, logs } = await buildBareApp();
  expect((await app.inject('/v1/me')).statusCode).toBe(401);
  expect((await app.inject('/nowhere')).statusCode).toBe(404);
  const lines = logs();
  const check = async (text: string) => {
    const refusals = new UndeclaredRefusals();
    for (const line of text.trim().split('\n')) refusals.read(line);
    await refusals.check(app);
  };
  await expect(check(lines)).resolves.toBeUndefined();
  await expect(check(lines.replace('sign_in_required', 'made_up'))).rejects.toThrow(
    'GET /v1/me 401 made_up',
  );
  await expect(check(lines.replace('"statusCode":401', '"statusCode":409'))).rejects.toThrow(
    'GET /v1/me 409 sign_in_required',
  );
  await app.close();
});
