import { checkPage, expect, open, signIn, test } from './app';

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

test('the unfinished stats search is not public', async ({ page, request }) => {
  expect((await open(page, '/stats-search'))?.status()).toBe(404);
  expect(await (await request.get('/sitemap.xml')).text()).not.toContain('stats-search');
});

test('search engines get the sitemap and stay out of the API', async ({ request }) => {
  const sitemap = await (await request.get('/sitemap.xml')).text();
  expect(sitemap.match(/<loc>/g)).toHaveLength(35);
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
