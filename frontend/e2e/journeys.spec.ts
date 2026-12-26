import { checkPage, expect, open, openSearch, test, WAKING } from './app';
import { lowContrastText } from './contrast';
import { addDays, lastNightsGame, seasonOf, today } from './fixtures.mjs';

const box = `/boxscore/${lastNightsGame()!.game_id}`;
// Home shows a season recap in summer, whatever day the tests run on.
const home = '/?offseason=0';

test.beforeEach(async ({ backend }) => backend.set({}));

test('home answers last night, today, leaders, standings and your team', async ({ page }) => {
  await open(page, home);
  await expect(page.getByRole('heading', { level: 2, name: 'Last night’s scores' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Celtics 102, Lakers 110, Final. Box score' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Knicks 121, Heat 118, Final\/OT/ })).toBeVisible();
  await expect(page.getByText(/^Results through .+\. Updated every morning\./)).toBeVisible();
  for (const name of ['Tonight’s games', 'League leaders', 'Standings', 'Headlines']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(page.getByText('Hockey story')).toHaveCount(0);

  await page.getByLabel('Follow a team').selectOption({ label: 'Los Angeles Lakers' });
  const team = page.locator('section', { has: page.getByRole('heading', { name: 'Your team' }) });
  await expect(team).toContainText('18-12, 3rd in the West');
  await expect(team).toContainText('Beat Celtics 110-102');
  await page.reload();
  await expect(team.getByRole('link', { name: 'Los Angeles Lakers' })).toBeVisible();
  await checkPage(page);
});

test('home has the scores of one day, and a button to the others', async ({ page }) => {
  await open(page, home);
  const before = page.getByRole('link', { name: 'Nuggets 101, Thunder 120, Final. Box score' });
  await expect(page.getByRole('link', { name: 'Celtics 102, Lakers 110, Final. Box score' })).toBeVisible();
  await expect(before).toHaveCount(0);
  await page.getByRole('link', { name: 'Show more games' }).click();
  await expect(page).toHaveURL(/\/scores$/);
  await expect(before).toBeVisible();
  const headings = page.getByRole('main').getByRole('heading', { level: 2 });
  await expect(headings).toHaveText([/^Last night’s scores/, /^Tonight’s games/, /^Earlier scores/]);
  await checkPage(page);
});

test('last night stays up while some of its scores are missing', async ({ page, backend }) => {
  await backend.set({ games: 'half in' });
  for (const path of [home, '/scores']) {
    await open(page, path);
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText('Last night’s scores');
    await expect(page.getByRole('link', { name: /Knicks 121, Heat 118/ })).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Awaiting score' })).toHaveCount(1);
    await expect(page.getByText('Final scores arrive every morning.')).toBeVisible();
    await checkPage(page);
  }
});

test('the next games take over six hours before the first one, and the scores move below them', async ({ page, backend }) => {
  await backend.set({ games: 'early game' });
  await open(page, home);
  await expect(page.getByRole('heading', { level: 2 }).nth(0)).toHaveText('Today’s games');
  await expect(page.getByRole('heading', { level: 2 }).nth(1)).toHaveText('Last night’s scores');
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: '1:00 PM EST' }).or(page.getByRole('main').getByRole('listitem').filter({ hasText: '2:00 PM EDT' }))).toBeVisible();
  await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Ask AI who played best' })).toHaveCount(0);
  await checkPage(page);
});

test('the summer home page recaps the season', async ({ page }) => {
  await open(page, '/?offseason=1');
  await expect(page.getByRole('heading', { level: 2, name: `${seasonOf(today())} season recap` })).toBeVisible();
  await expect(page.getByText('Knicks beat the Nuggets 4-1')).toBeVisible();
  await expect(page.getByText('Game 5', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'LeBron James' }).first()).toBeVisible();
  await checkPage(page);
});

test('scores → box score → player', async ({ page }) => {
  await open(page, '/scores');
  // Games that have not been played show a time and lead nowhere.
  await expect(page.getByRole('link', { name: /Lakers at Nuggets/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Celtics 102, Lakers 110, Final. Box score' }).click();
  await expect(page).toHaveURL(new RegExp(`${box}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Celtics 102, Lakers 110' })).toBeAttached();
  await expect(page.getByRole('table').first()).toContainText('Points by period');
  await expect(page.getByRole('row', { name: /^Bench points/ })).toContainText('30');
  await checkPage(page);

  const tabs = page.getByRole('tablist', { name: 'Box score view' });
  await tabs.getByRole('tab', { name: 'Box score' }).press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: 'Advanced' })).toBeFocused();
  await expect(page.getByRole('tabpanel', { name: 'Advanced' })).toContainText('118.4');
  // Nobody has an assist percentage on file, so the column is not there.
  await expect(page.getByRole('columnheader', { name: 'AST%' })).toHaveCount(0);
  await expect(page.getByRole('row', { name: 'Field goals 8-17 (47.1%) 8-17 (47.1%)' })).toBeVisible();
  await tabs.getByRole('tab', { name: 'Advanced' }).press('ArrowLeft');
  await page.getByRole('tabpanel').getByRole('link', { name: /James/ }).click();
  await expect(page).toHaveURL(/\/players\/2544$/);
  await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
});

test('an old box score leaves out what was not recorded', async ({ page }) => {
  await open(page, '/boxscore/0049600088');
  await expect(page.getByRole('heading', { level: 1, name: 'Jazz 86, Bulls 90' })).toBeAttached();
  for (const text of ['Bench', 'Starters', 'Points by period', 'Advanced', 'Bench points']) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  await checkPage(page);
});

test('days can be stepped through, picked, and are never a dead end', async ({ page }) => {
  await open(page, '/scores');
  await page.getByRole('link', { name: 'Previous day' }).click();
  await expect(page).toHaveURL(new RegExp(`date=${addDays(today(), -1)}`));
  await expect(page.getByRole('link', { name: /Lakers 110/ })).toBeVisible();

  await page.getByLabel('Go to a date').fill('1997-06-12');
  await expect(page.getByRole('heading', { level: 1, name: 'Thursday, June 12, 1997' })).toBeVisible();
  await expect(page.getByText('No regular season or playoff games on this day.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Wednesday, June 11, 1997' })).toBeVisible();
  await checkPage(page);
  await page.getByRole('link', { name: 'Friday, June 13, 1997', exact: true }).click();
  await expect(page.getByRole('link', { name: /Jazz 86, Bulls 90/ })).toBeVisible();

  await open(page, '/scores?date=not-a-date');
  await expect(page).toHaveURL(/\/scores$/);
});

test('scores that were unavailable appear without a reload', async ({ page, backend }) => {
  await backend.set({ all: 'failed' });
  await open(page, '/scores');
  await expect(page.getByText(WAKING)).toBeVisible();
  await expect(page.getByText(/No games|No results/)).toHaveCount(0);
  await page.evaluate(() => { (window as { sameVisit?: boolean }).sameVisit = true; });
  await backend.set({});
  await expect(page.getByRole('link', { name: /Lakers 110/ })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => (window as { sameVisit?: boolean }).sameVisit)).toBe(true);
  await checkPage(page);
});

test('an empty schedule is not called an outage', async ({ page, backend }) => {
  await backend.set({ games: 'empty' });
  await open(page, '/scores');
  await expect(page.getByText('No results yet this season.')).toBeVisible();
  await expect(page.getByText(WAKING)).toHaveCount(0);
  await checkPage(page);
});

for (const [name, path, scenario, missing] of [
  ['box score', box, 'boxscore', 'We don’t have this game'],
  ['player', '/players/2544', 'player', 'We couldn’t find that player'],
  ['player by name', '/players/lebron-james', 'player', 'We couldn’t find that player'],
]) {
  test(`${name}: missing and unavailable are different`, async ({ page, backend }) => {
    await backend.set({ [scenario]: 'failed' });
    await open(page, path);
    await expect(page.getByText(WAKING)).toBeVisible();
    await expect(page.getByText(missing)).toHaveCount(0);
    await backend.set({ [scenario]: 'empty', awards: 'empty' });
    await open(page, path);
    await expect(page.getByRole('heading', { name: missing })).toBeVisible();
  });
}

test('addresses that cannot be real answer 404 without asking the backend', async ({ page, backend }) => {
  await open(page, '/news');
  await backend.set({});
  for (const path of ['/nope', '/boxscore/abc', '/boxscore/0072600001', '/players/007', '/players/%20', '/teams/nope']) {
    expect((await open(page, path))?.status(), path).toBe(404);
    await expect(page.locator('main h1')).toBeVisible();
  }
  expect(await backend.requests()).toEqual([]);
});

test('player page: career, switches, game log and awards', async ({ page }) => {
  expect((await page.request.get('/players/lebron-james', { maxRedirects: 0 })).status()).toBe(308);
  await open(page, '/players/lebron-james');
  await expect(page).toHaveURL(/\/players\/2544$/);
  await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
  // 10 games at 30 and 30 games at 20: weighted by games, not the average of the two rows.
  const career = page.getByRole('row', { name: /^Career/ });
  await expect(career).toContainText('22.5');
  await page.getByRole('button', { name: 'Totals' }).click();
  await expect(career).toContainText('900');
  await page.getByRole('button', { name: 'Playoffs' }).click();
  // One playoff run is its own total, so there is no career row to repeat it.
  await expect(page.getByRole('row', { name: /LAL 5 175 140/ })).toBeVisible();
  await expect(career).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Awards and honors' })).toBeVisible();
  await checkPage(page);
  await page.getByRole('combobox', { name: 'Season', exact: true }).selectOption({ index: 1 });
  await expect(page).toHaveURL(/season=\d{4}-\d{2}/);
  await expect(page.getByRole('heading', { name: 'Game log' })).toBeVisible();
});

test('a career missing its first seasons is not presented as complete', async ({ page }) => {
  await open(page, '/players/893');
  await expect(page.getByText(/^Covers 1996-97 to 1997-98 only/)).toBeVisible();
  await expect(page.getByRole('row', { name: /^Career/ })).toHaveCount(0);
  await expect(page.getByText('ShAI career rating')).toHaveCount(0);
  await checkPage(page);
});

test('players from before box scores show only what was recorded', async ({ page, backend }) => {
  await open(page, '/players/76375');
  await expect(page.getByRole('row', { name: '1961-62 PHW 80 48.5 50.4 25.7 2.4' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'Career 159 48.1 44.4 26.4 2.1' })).toBeVisible();
  await expect(page.getByText('80 games, 48.5 minutes per game')).toBeVisible();
  const headings = page.getByRole('region', { name: 'Regular season stats by season' }).getByRole('columnheader');
  await expect(headings).toHaveText(['Season', 'Team', 'GP', 'MIN', 'PTS', 'REB', 'AST', 'FG%', 'FT%']);
  // Nothing may lead to games or team pages that do not exist.
  await expect(page.getByText('Game log')).toHaveCount(0);
  await expect(page.locator('main a')).toHaveCount(0);
  await expect(page.getByText('ShAI career rating')).toHaveCount(0);
  await checkPage(page);

  await open(page, '/players/76764');
  await expect(page.getByText('60 games', { exact: true })).toBeVisible();
  await expect(headings).toHaveText(['Season', 'Team', 'GP', 'PTS', 'AST', 'FG%', 'FT%']);
  await expect(page.locator('main')).not.toContainText(/–|minutes|Rebounds/);
  await page.getByRole('button', { name: 'Totals' }).click();
  await expect(page.getByRole('row', { name: /^1946-47 PHW 60 1,389 25/ })).toBeVisible();
  await checkPage(page);
  expect((await backend.requests()).filter(({ path }) => path.endsWith('/gamelog'))).toEqual([]);
});

test('one failed section does not take the player page down', async ({ page, backend }) => {
  await backend.set({ awards: 'failed' });
  await open(page, '/players/2544');
  await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'By season' })).toBeVisible();
  await expect(page.getByText(WAKING)).toHaveCount(0);
});

test('teams: standings → a season under an old name', async ({ page }) => {
  await open(page, '/teams');
  await expect(page.getByRole('heading', { level: 1, name: 'Standings' })).toBeVisible();
  await checkPage(page);
  await page.getByLabel('Season').selectOption('2005-06');
  await expect(page).toHaveURL(/season=2005-06/);
  await page.getByRole('link', { name: 'SuperSonics', exact: true }).click();
  await expect(page).toHaveURL(/\/teams\/oklahoma-city-thunder\?season=2005-06/);
  await expect(page.getByText(/As the Seattle SuperSonics/)).toBeVisible();
  await expect(page.getByText(/^Magic Johnson #32, Fixture Announcer$/)).toBeVisible();
  await checkPage(page);
});

test('leaders: every list, then one in full', async ({ page }) => {
  await open(page, '/players');
  await expect(page.getByRole('heading', { level: 1, name: 'League leaders' })).toBeVisible();
  await checkPage(page);
  await page.getByRole('link', { name: 'Top 50 in points' }).click();
  await expect(page).toHaveURL(/stat=/i);
  await expect(page.getByRole('row', { name: /LeBron James/ })).toContainText('30.4');
  await checkPage(page);
});

test('search by keyboard and by pointer', async ({ page }) => {
  await open(page, '/scores');
  const input = await openSearch(page);
  await input.fill('LeBron');
  const option = page.getByRole('option', { name: /LeBron James/ });
  await expect(option).toBeVisible();
  const list = (await page.getByRole('listbox').boundingBox())!;
  expect(list.x).toBeGreaterThanOrEqual(0);
  expect(list.x + list.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await input.press('ArrowDown');
  await input.press('ArrowUp');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/players\/2544$/);
  await expect(input).toBeHidden();
  await openSearch(page);
  await input.fill('Lakers');
  await page.getByRole('option', { name: /Los Angeles Lakers/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Los Angeles Lakers' })).toBeVisible();
});

for (const mode of ['empty', 'failed', 'stalled', 'limited']) {
  test(`search ${mode} and recovery`, async ({ page, backend }) => {
    await backend.set({ search: mode });
    await open(page, '/scores');
    const input = await openSearch(page);
    await input.fill('LeBron');
    if (mode !== 'empty') await expect(page.locator('form p').filter({ hasText: 'Names can’t be looked up right now.' })).toBeVisible({ timeout: 8000 });
    // No page is offered that nobody found. The text can still be asked about.
    await expect(page.getByRole('option', { name: 'Ask ShAI: LeBron' })).toBeVisible();
    await expect(page.getByRole('option', { name: /Player, / })).toHaveCount(0);
    await backend.set({});
    await input.fill('LeBron James');
    await page.getByRole('option', { name: /LeBron James/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
  });
}

test('each backend read is charged to the app or to one visitor, never both', async ({ page, request, backend }) => {
  const visitorOf = async (path: string) => (await backend.requests()).filter(record => record.path === path);
  await page.setExtraHTTPHeaders({ 'x-fixture-client-ip': '192.0.2.1', 'x-shai-visitor-id': 'forged', 'x-shai-shared-read': 'forged', 'x-forwarded-for': '198.51.100.1' });
  await open(page, '/scores');
  for (const record of await visitorOf('/v1/games')) expect(record).toMatchObject({ shared: '1', visitor: null });
  await open(page, box);
  const [read] = await visitorOf(box.replace('boxscore', 'v1/boxscores'));
  expect(read).toMatchObject({ shared: null, visitor: expect.stringMatching(/^[0-9a-f]{64}$/) });

  await backend.set({ search: 'limited' });
  const search = (ip: string) => request.get('/api/search/suggestions?q=LeBron', { headers: { 'x-fixture-client-ip': ip } });
  const limited = await search('192.0.2.1');
  expect(limited.status()).toBe(429);
  expect(limited.headers()['retry-after']).toBe('30');
  await search('192.0.2.2');
  const [first, second] = await visitorOf('/v1/search/suggestions');
  expect(first.visitor).toBe(read.visitor);
  expect(second.visitor).toMatch(/^[0-9a-f]{64}$/);
  expect(second.visitor).not.toBe(first.visitor);
});

test('the contrast check notices faint text', async ({ page }) => {
  await open(page, '/scores');
  await page.locator('main').evaluate(main => main.insertAdjacentHTML('beforeend', '<p style="color:#999;background:#fff">Too faint</p>'));
  expect(await lowContrastText(page)).toEqual(['2.85 "Too faint"']);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`text is readable in the ${colorScheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const paths = [home, '/?offseason=1', '/scores', `/scores?date=${today()}`, box, '/teams', `/teams/oklahoma-city-thunder?season=2005-06`, '/players', '/players?stat=PTS', '/players/2544', '/news', '/signin', '/signup', '/logout', '/nope'];
    for (const path of paths) {
      await open(page, path);
      await expect(page.locator('h1').first()).toBeAttached();
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      expect(await lowContrastText(page), path).toEqual([]);
    }
  });
}

test('the theme can be changed and is remembered with permission', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, '/scores');
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await page.getByRole('button', { name: 'Remember', exact: true }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('seasons run from 1996-97 to the current one', async ({ page }) => {
  await open(page, '/teams');
  const seasons = await page.getByLabel('Season').locator('option').allInnerTexts();
  expect(seasons[0]).toBe(seasonOf(today()));
  expect(seasons.at(-1)).toBe('1996-97');
});
