import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

const MAIL = `http://127.0.0.1:${process.env['MAIL_PORT'] ?? '54331'}/api/v1`;

async function readCode(email: string): Promise<string> {
  let code: string | undefined;
  await expect(async () => {
    const found = (await (
      await fetch(`${MAIL}/search?query=${encodeURIComponent(`to:${email}`)}`)
    ).json()) as { messages: { ID: string }[] };
    const mail = (await (await fetch(`${MAIL}/message/${found.messages[0]?.ID}`)).json()) as {
      Text: string;
    };
    code = /\b\d{6}\b/.exec(mail.Text)?.[0];
    expect(code).toBeDefined();
  }).toPass({ timeout: 10_000 });
  return code ?? '';
}
const check = async (page: Page) =>
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);

test.use({ baseURL: undefined });
test('a person signs up, confirms with the code and makes an account', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') refused.push(message.text());
  });
  const email = `m8-base-${randomUUID()}@example.com`;
  await page.goto(process.env['E2E_URL'] ?? '');
  await expect(page.getByText('results')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveCount(0);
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
  expect(refused).toEqual([]);
});
