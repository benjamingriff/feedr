import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';

async function signIn(page: Page, name: string, seed = false) {
  const { token, userId }: { token: string; userId: string } = JSON.parse(
    execFileSync('pnpm', ['-s', 'account:create', name], { encoding: 'utf8' }),
  );
  if (seed) execFileSync('pnpm', ['-s', 'seed', userId]);
  const origin = process.env.FEEDR_WEB_URL!;
  await page.addInitScript(
    ({ origin, token }) => {
      if (location.origin === origin) sessionStorage.setItem('token', token);
    },
    { origin, token },
  );
  await page.goto(origin);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Meal plan' })).toBeVisible();
}

test('plan a recipe, cook it and dish up by weight', async ({ page }) => {
  await signIn(page, 'Sam', true);
  await page.getByRole('link', { name: 'Meal plan' }).click();
  await page.getByRole('button', { name: 'Add dinner' }).click();
  await page.getByRole('button', { name: 'Chickpea & spinach curry, Jess' }).click();
  await page.getByRole('button', { name: 'dinner: Chickpea & spinach curry' }).click();
  await page.getByRole('button', { name: 'Start cooking · 4 steps' }).click();
  for (const step of ['02', '03', '04']) {
    await page.getByRole('button', { name: `Next · Step ${step}` }).click();
  }
  await page.getByRole('button', { name: 'Finish · Dish up' }).click();
  await page.getByLabel('The whole dish').fill('880');
  await page.getByRole('button', { name: 'Save weight' }).click();
  // Sam's target is 2,400 kcal and Jess uses the 2,000 kcal default.
  await expect(page.getByText('480 g', { exact: true })).toBeVisible();
  await expect(page.getByText('400 g', { exact: true })).toBeVisible();
});

test('shopping ticks survive a reload', async ({ page }) => {
  await signIn(page, 'Sam', true);
  await page.getByRole('link', { name: 'Shopping list' }).click();
  const item = page.getByRole('checkbox', { name: 'Spinach', exact: true });
  await item.click();
  await expect(item).toBeChecked();
  await page.reload();
  await expect(item).toBeChecked();
  await expect(page.getByRole('heading', { name: 'Ready · 1' })).toBeVisible();
});

test('join a shared plan and lose access on leaving', async ({ page: host, browser }) => {
  await signIn(host, 'Sam', true);
  await host.getByRole('link', { name: 'Account' }).click();
  await host.getByRole('button', { name: 'Invite to your home' }).click();
  const code = await host.getByText(/^[A-Z0-9]{4} [A-Z0-9]{4}$/).innerText();

  const guest = await browser.newPage();
  await signIn(guest, 'Alex');
  const sharedDinner = guest.getByRole('button', { name: 'dinner: Mushroom risotto' });
  const dinnerUrl = await test.step('join with the invite and see the shared dinner', async () => {
    await guest.getByRole('link', { name: 'Account' }).click();
    await guest.getByRole('button', { name: 'Join with a code' }).click();
    await guest.getByLabel('Invite code').fill(code);
    await guest.getByRole('button', { name: 'Continue' }).click();
    await expect(guest.getByText('Join Sam’s home?')).toBeVisible();
    await guest.getByRole('button', { name: 'Join home' }).click();
    await expect(guest.getByText('3 people')).toBeVisible();
    await guest.getByRole('link', { name: 'Back to Home' }).click();
    await guest.getByRole('link', { name: 'Meal plan' }).click();
    await sharedDinner.click();
    await expect(guest.getByRole('heading', { name: 'Mushroom risotto' })).toBeVisible();
    const url = guest.url();
    await guest.getByRole('link', { name: 'Back to Plan' }).click();
    return url;
  });

  await test.step('leave and see only a fresh plan', async () => {
    await guest.getByRole('link', { name: 'Back to Home' }).click();
    await guest.getByRole('link', { name: 'Account' }).click();
    await guest.getByRole('button', { name: 'Leave home' }).click();
    await expect(guest.getByText('Leave this home?')).toBeVisible();
    await guest.getByRole('button', { name: 'Leave home' }).click();
    await expect(guest.getByText('1 person')).toBeVisible();
    await guest.getByRole('link', { name: 'Back to Home' }).click();
    await guest.getByRole('link', { name: 'Meal plan' }).click();
    await expect(guest.getByText(/21 meals left to plan/)).toBeVisible();
    await expect(sharedDinner).toHaveCount(0);

    // A bookmark to the old dinner must no longer grant access either.
    const service = guest.waitForResponse(/\/api\/services\//);
    await guest.goto(dinnerUrl);
    expect((await service).status()).toBe(404);
  });
  await guest.close();
});

test('editing my daily target persists', async ({ page }) => {
  await signIn(page, 'Sam');
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByRole('button', { name: 'Edit Sam' }).click();
  await page.getByLabel('Daily kcal').fill('2150');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/2,150 kcal/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/2,150 kcal/)).toBeVisible();
});
