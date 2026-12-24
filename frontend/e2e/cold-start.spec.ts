import { encode } from 'next-auth/jwt';

import { expect, open, test, WAKING } from './app';
import { lastNightsGame } from './fixtures.mjs';

// One story, in order, against one production server: the backend sleeps, wakes, sleeps
// again and then has new results.
test.describe.configure({ mode: 'serial' });

const box = `/boxscore/${lastNightsGame()!.game_id}`;
const revalidate = { headers: { Authorization: 'Bearer fixture-revalidate-secret' } };

test('first visit while the backend sleeps fills in on its own', async ({ page, backend }) => {
  await backend.set({ all: 'failed' });
  await open(page, '/scores');
  await expect(page.getByText(WAKING)).toBeVisible();
  await page.evaluate(() => { (window as { sameVisit?: boolean }).sameVisit = true; });
  await backend.set({});
  await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => (window as { sameVisit?: boolean }).sameVisit)).toBe(true);
});

test('a page of links does not load what they lead to', async ({ page, backend }) => {
  await backend.set({});
  await open(page, '/players');
  await page.mouse.wheel(0, 3000);
  await page.waitForLoadState('networkidle');
  await open(page, '/teams');
  await page.waitForLoadState('networkidle');
  expect((await backend.requests()).filter(({ path }) => /^\/v1\/(players|teams)\/\d+|boxscores/.test(path))).toEqual([]);
});

test('pages seen once are served without asking the backend again', async ({ page, backend }) => {
  for (const path of ['/teams', '/players', box, '/players/2544']) await open(page, path);
  await backend.set({});
  for (const path of ['/scores', '/teams', '/players', box]) await open(page, path);
  expect(await backend.requests()).toEqual([]);
});

test('when the backend sleeps again, visitors keep the last good pages', async ({ page, request, backend }) => {
  await backend.set({ all: 'failed' });
  // The daily job marks everything stale. A refresh that fails must not cost us the old copy.
  expect((await request.post('/api/revalidate', revalidate)).status()).toBe(200);
  for (let visit = 0; visit < 2; visit += 1) {
    await open(page, '/scores');
    await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toBeVisible();
    await open(page, '/teams');
    await expect(page.getByRole('link', { name: 'Lakers', exact: true })).toBeVisible();
    await open(page, box);
    await expect(page.getByRole('heading', { level: 1, name: 'Celtics 102, Lakers 110' })).toBeAttached();
    await open(page, '/players/2544');
    await expect(page.getByRole('row', { name: /^Career/ })).toContainText('22.5');
  }
  expect((await backend.requests()).length).toBeGreaterThan(0);
});

test('new results show after the daily job revalidates', async ({ page, request, backend }) => {
  await backend.set({ homeScore: 111 });
  expect(await (await request.post('/api/revalidate', { ...revalidate, data: { tags: ['scores'] } })).json()).toEqual({ ok: true, revalidated: ['scores'] });
  await expect(async () => {
    await open(page, '/scores');
    await expect(page.getByRole('link', { name: /Celtics 102, Lakers 111/ })).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
});

test('only the daily job can revalidate', async ({ request }) => {
  expect((await request.post('/api/revalidate')).status()).toBe(401);
  expect((await request.post('/api/revalidate', { headers: { Authorization: 'Bearer wrong' } })).status()).toBe(401);
  expect((await request.post('/api/revalidate', { ...revalidate, data: { tags: ['nope'] } })).status()).toBe(400);
  expect((await request.get('/api/revalidate', revalidate)).status()).toBe(405);
});

test('a signed-in visitor never shows up in anyone else’s page', async ({ browser, baseURL }) => {
  const name = 'authjs.session-token';
  const value = await encode({ secret: 'fixture-only-auth-secret', salt: name, token: { sub: 'google:1', name: 'Private Name', email: 'private@example.com' } });
  const signedIn = await browser.newContext({ baseURL });
  await signedIn.addCookies([{ name, value, url: baseURL!, httpOnly: true, sameSite: 'Lax' }]);
  const stranger = await browser.newContext({ baseURL });
  for (const path of ['/', '/scores', '/teams', '/players/2544']) {
    const own = await signedIn.request.get(path);
    // The name arrives in the browser, so even the visitor's own page does not carry it.
    expect(await own.text()).not.toMatch(/Private Name|private@example\.com/);
    const other = await (await stranger.request.get(path)).text();
    expect(own.headers()['cache-control'] ?? '', path).not.toMatch(/public|s-maxage/);
    expect(other).not.toMatch(/Private Name|private@example\.com/);
  }
  const page = await signedIn.newPage();
  await page.goto('/scores');
  await expect(page.getByRole('banner')).toContainText('Private');
  await signedIn.close();
  await stranger.close();
});
