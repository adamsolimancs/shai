import { checkPage, expect, open, openSearch, signIn, test } from './app';

// Behaviour that the development server does not have, or has differently.
test.beforeEach(async ({ backend }) => backend.set({}));

for (const path of ['/players/%E0%A4%A', '/players/%', '/players/%FF?season=2005-06', '/teams/%E0%A4%A', '/teams/lakers%C3', '/boxscore/%FF']) {
  test(`${path} cannot be read, so it leads nowhere`, async ({ page, backend }) => {
    expect((await open(page, path))?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: 'There’s nothing at this address' })).toBeVisible();
    await checkPage(page);
    expect(await backend.requests()).toEqual([]);
  });
}

test('names with accents or spaces still reach their page', async ({ page, request }) => {
  for (const [from, to] of [
    ['/players/LeBron%20James', '/players/2544'],
    [`/players/${encodeURIComponent('Nikola Đurišić')}`, '/players/1642365'],
    ['/teams/Los%20Angeles%20Lakers', '/teams/los-angeles-lakers'],
  ]) {
    const response = await request.get(from, { maxRedirects: 0 });
    expect([response.status(), response.headers().location]).toEqual([308, to]);
  }
  await open(page, '/players/LeBron%20James');
  await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
});

test('no other site can show a page in a frame', async ({ request }) => {
  for (const path of ['/', '/ask', '/signin', '/players/2544']) {
    const headers = (await request.get(path)).headers();
    expect([path, headers['content-security-policy'], headers['x-frame-options']]).toEqual([path, "frame-ancestors 'self'", 'SAMEORIGIN']);
  }
});

test('the unfinished stats search is not public', async ({ page, request }) => {
  expect((await open(page, '/stats-search'))?.status()).toBe(404);
  expect(await (await request.get('/sitemap.xml')).text()).not.toContain('stats-search');
});

test('search engines get the sitemap and stay out of the API', async ({ request }) => {
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap.match(/<loc>/g)).toHaveLength(36);
  expect(sitemap).toContain('/teams/los-angeles-lakers</loc>');
  expect(await (await request.get('/robots.txt')).text()).toMatch(/Disallow: \/api\/[\s\S]*sitemap\.xml/);
  expect((await request.get('/api/search/suggestions?q=LeBron')).headers()['x-robots-tag']).toBe('noindex, nofollow');
});

test('a profile is saved, and only its owner sees it', async ({ page, context, browser, baseURL, backend }) => {
  await signIn(context, baseURL!);
  await open(page, '/profile');
  await page.getByLabel('Display name').fill('New Name');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Profile updated.')).toBeVisible();
  expect((await backend.requests()).filter(({ method }) => method === 'PATCH')).toHaveLength(1);
  await page.reload();
  await expect(page.getByLabel('Display name')).toHaveValue('New Name');
  const stranger = await browser.newContext({ baseURL });
  expect((await stranger.request.get('/profile', { maxRedirects: 0 })).status()).toBe(307);
  await stranger.close();
});

// Production starts without an OpenAI key, and this build has none either.
test('without the assistant the site offers no questions, and search still finds pages', async ({ page, request, baseURL }) => {
  await open(page, '/');
  await expect(page.getByRole('heading', { level: 1, name: 'Find any player or team' })).toBeVisible();
  await expect(page.locator('a[href^="/ask"]')).toHaveCount(0);
  const input = page.getByRole('combobox', { name: 'Search players and teams' });
  await input.fill('lebr');
  await expect(page.getByRole('option', { name: /LeBron James/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /Ask ShAI/ })).toHaveCount(0);
  await input.press('Tab');
  await expect(input).toHaveValue(/^lebron james$/i);
  await input.press('Enter');
  await expect(page).toHaveURL(/\/players\/2544$/);

  await openSearch(page);
  await input.fill('who leads the league in scoring');
  await expect(page.locator('form p').filter({ hasText: 'No player or team matches that.' })).toBeVisible();
  await input.press('Enter');
  await expect(page).toHaveURL(/\/players\/2544$/);
  await page.getByRole('option', { name: /League leaders/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'League leaders' })).toBeVisible();

  await open(page, '/ask?q=Who+leads%3F');
  await expect(page.getByRole('heading', { level: 1, name: 'Questions are turned off right now' })).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await checkPage(page);
  const refused = await request.post('/api/ask', { headers: { origin: baseURL! }, data: { messages: [{ role: 'user', content: 'Who leads?' }] } });
  expect([refused.status(), (await refused.json()).error.code]).toEqual([503, 'disabled']);
});
