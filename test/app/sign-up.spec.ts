import { randomUUID } from 'node:crypto';

import { check, expect, readCode, test } from './person.ts';

test('a person signs up, confirms with the code and makes an account', async ({ page }) => {
  const email = `m8-server-${randomUUID()}@example.com`;
  await page.goto('/');
  await expect(page.getByText('results')).toBeVisible();
  await check(page);

  await page.getByRole('link', { name: 'Me' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(randomUUID());
  await page.getByRole('button', { name: 'Sign up' }).click();
  await page.getByLabel('Code from the email').fill(await readCode(email));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('status')).toHaveText('Signed in');
  await page.getByLabel('Handle').fill(`e2e_${randomUUID().slice(0, 8)}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Account made')).toBeVisible();
  await check(page);

  await page.getByRole('link', { name: 'Inventory' }).click();
  await expect(page.getByText('Hello e2e_')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Hello e2e_')).toBeVisible();
});
