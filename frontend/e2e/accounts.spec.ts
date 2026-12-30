import type { Page } from '@playwright/test';

import { checkPage, expect, open, signIn, test } from './app';

const TRY_AGAIN = 'We couldn’t save your profile. Please try again in a minute.';
const nameField = (page: Page) => page.getByLabel('Display name');
const usernameField = (page: Page) => page.getByLabel(/^Username/);
const save = (page: Page) => page.getByRole('button', { name: 'Save changes' });
const status = (page: Page) => page.getByRole('main').getByRole('status');
const account = (page: Page) => page.getByRole('banner').getByRole('link', { name: /^(Sign in|Fixture|New)$/ });

test.beforeEach(async ({ backend }) => backend.set({}));

test.describe('signed out', () => {
  test('the header leads to sign-in, and from there to creating an account and back', async ({ page }) => {
    await open(page, '/scores');
    await account(page).click();
    await expect(page).toHaveURL(/\/signin$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await checkPage(page);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Create an account' })).toBeVisible();
    await checkPage(page);
    await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/signin$/);
  });

  test('without Google’s keys the buttons are off and say why', async ({ page }) => {
    for (const [path, name] of [['/signin', 'Continue with Google'], ['/signup', 'Sign up with Google']]) {
      await open(page, path);
      await expect(page.getByRole('button', { name })).toBeDisabled();
      await expect(status(page)).toHaveText(/^Sign-in is off/);
    }
  });

  test('a profile needs a session, and one that ran out does not count', async ({ page, context, baseURL }) => {
    await open(page, '/profile');
    await expect(page).toHaveURL(/\/signin$/);
    await signIn(context, baseURL!, undefined, -86_400);
    await open(page, '/profile');
    await expect(page).toHaveURL(/\/signin$/);
    await expect(account(page)).toHaveText('Sign in');
    await open(page, '/logout');
    await expect(page.getByRole('heading', { level: 1, name: 'You’re signed out' })).toBeVisible();
    await checkPage(page);
  });
});

test.describe('signed in', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    await signIn(context, baseURL!);
    await page.setExtraHTTPHeaders({ 'x-fixture-client-ip': '192.0.2.1' });
    await open(page, '/profile');
    // The header's look at the session also renews its cookie, so let that finish first.
    await expect(account(page)).toHaveText('Fixture');
  });

  test('a saved profile is sent once, shows in the header, and is there on the next visit', async ({ page, context, backend }) => {
    await expect(nameField(page)).toHaveValue('Fixture Fan');
    await expect(usernameField(page)).toHaveValue('');
    await expect(page.getByText('fixture@example.com')).toBeVisible();
    await checkPage(page);
    await nameField(page).fill('  New Name ');
    await usernameField(page).fill('Fixture_Fan');
    await usernameField(page).press('Enter');
    await expect(status(page)).toHaveText('Profile updated.');
    expect(await backend.requests()).toEqual([{
      method: 'PATCH', path: '/v1/user-accounts/by-auth-user/google%3A1', query: '', body: { name: 'New Name', username: 'fixture_fan' },
      visitor: expect.stringMatching(/^[0-9a-f]{64}$/), shared: null,
    }]);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Scores' }).click();
    await expect(account(page)).toHaveText('New');

    await page.close();
    const later = await context.newPage();
    await later.goto('/profile');
    await expect(nameField(later)).toHaveValue('New Name');
    await expect(usernameField(later)).toHaveValue('fixture_fan');
    await expect(later.getByRole('banner')).toContainText('New');
  });

  test('a username can be removed', async ({ page, backend }) => {
    await usernameField(page).fill('fixture_fan');
    await save(page).click();
    await expect(status(page)).toHaveText('Profile updated.');
    await page.reload();
    await expect(usernameField(page)).toHaveValue('fixture_fan');
    await usernameField(page).fill('');
    await save(page).click();
    await expect.poll(async () => (await backend.requests()).map(({ body }) => body)).toEqual([
      { name: 'Fixture Fan', username: 'fixture_fan' }, { name: 'Fixture Fan', username: null },
    ]);
    await expect(status(page)).toHaveText('Profile updated.');
    await page.reload();
    await expect(usernameField(page)).toHaveValue('');
  });

  test('a username someone else has can be corrected', async ({ page }) => {
    await nameField(page).fill('New Name');
    await usernameField(page).fill('taken');
    await save(page).click();
    await expect(status(page)).toHaveText('That username is already in use.');
    // Nothing that was typed is lost, and nothing was saved.
    await expect(nameField(page)).toHaveValue('New Name');
    await expect(usernameField(page)).toHaveValue('taken');
    await checkPage(page);
    await usernameField(page).fill('free_name');
    await save(page).click();
    await expect(status(page)).toHaveText('Profile updated.');
  });

  test('a rejected change is not remembered', async ({ page }) => {
    await nameField(page).fill('New Name');
    await usernameField(page).fill('taken');
    await save(page).click();
    await expect(status(page)).toHaveText('That username is already in use.');
    await page.reload();
    await expect(nameField(page)).toHaveValue('Fixture Fan');
    await expect(usernameField(page)).toHaveValue('');
  });

  test('names the backend would refuse are not sent', async ({ page, backend }) => {
    await nameField(page).fill('   ');
    await save(page).click();
    await expect(status(page)).toHaveText('Display name is required.');
    await nameField(page).fill('Fixture Fan');
    await usernameField(page).fill('two words');
    await save(page).click();
    await expect(status(page)).toHaveText('Username must be 3-24 characters and use only letters, numbers, or underscores.');
    expect(await backend.requests()).toEqual([]);
  });

  for (const [mode, reason] of [['failed', 'its database is down'], ['dropped', 'it cannot be reached']]) {
    test(`the edit survives while the backend fails because ${reason}`, async ({ page, backend }) => {
      await backend.set({ account: mode });
      await nameField(page).fill('New Name');
      await usernameField(page).fill('fixture_fan');
      await save(page).click();
      await expect(status(page)).toHaveText(TRY_AGAIN);
      await expect(nameField(page)).toHaveValue('New Name');
      await expect(usernameField(page)).toHaveValue('fixture_fan');
      await checkPage(page);
      await backend.set({});
      await save(page).click();
      await expect(status(page)).toHaveText('Profile updated.');
      await page.reload();
      await expect(nameField(page)).toHaveValue('New Name');
    });
  }

  test('a slow save shows it is working and cannot be sent twice', async ({ page, backend }) => {
    await backend.set({ account: 'held' });
    await nameField(page).fill('New Name');
    await save(page).click();
    const saving = page.getByRole('button', { name: 'Saving…' });
    await expect(saving).toBeDisabled();
    await nameField(page).press('Enter');
    await expect.poll(async () => (await backend.requests()).length).toBe(1);
    await backend.set({});
    await expect(status(page)).toHaveText('Profile updated.');
    expect(await backend.requests()).toEqual([]); // Counted from the release.
  });

  test('a session that runs out while the form is open saves nothing', async ({ page, context, baseURL, backend }) => {
    await signIn(context, baseURL!, undefined, -86_400);
    await nameField(page).fill('New Name');
    await save(page).click();
    await expect(status(page)).toHaveText('You need to sign in to update your profile.');
    await expect(nameField(page)).toHaveValue('New Name');
    expect(await backend.requests()).toEqual([]);
  });

  test('an account that is gone asks to sign in again', async ({ page, backend }) => {
    await backend.set({ account: 'missing' });
    await save(page).click();
    await expect(status(page)).toHaveText('Sign in again to update your profile.');
  });

  test('extra form fields cannot change someone else’s account', async ({ page, backend }) => {
    await page.locator('main form').evaluate(form => {
      for (const [name, value] of Object.entries({ id: 'google:2', auth_user_id: 'google:2', email: 'other@example.com', is_admin: 'true' })) {
        form.insertAdjacentHTML('beforeend', `<input type="hidden" name="${name}" value="${value}">`);
      }
    });
    await save(page).click();
    await expect(status(page)).toHaveText('Profile updated.');
    expect((await backend.requests()).map(({ path, body }) => [path, body])).toEqual([
      ['/v1/user-accounts/by-auth-user/google%3A1', { name: 'Fixture Fan', username: null }],
    ]);
  });

  test('sign-in pages say who is already signed in', async ({ page }) => {
    for (const path of ['/signin', '/signup']) {
      await open(page, path);
      await expect(page.getByText('You’re signed in as fixture@example.com.')).toBeVisible();
      await expect(page.getByRole('button', { name: /Google/ })).toHaveCount(0);
      await checkPage(page);
    }
  });

  test('signing out ends the session, but only when asked', async ({ page, context }) => {
    await page.getByRole('link', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Sign out of ShAI?' })).toBeVisible();
    await checkPage(page);
    await page.getByRole('link', { name: 'Stay signed in' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(account(page)).toHaveText('Fixture');

    await open(page, '/logout');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(account(page)).toHaveText('Sign in');
    expect((await context.cookies()).filter(({ name }) => name.includes('session-token'))).toEqual([]);
    await open(page, '/profile');
    await expect(page).toHaveURL(/\/signin$/);
  });
});
