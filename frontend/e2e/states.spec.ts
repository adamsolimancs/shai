import { checkPage, expect, open, test, WAKING } from './app';
import { lastNightsGame, seasonOf, today } from './fixtures.mjs';

// What every page does when the backend is slow, has nothing, or is down. "Nothing yet" and
// "could not ask" must never be mistaken for each other.
const season = seasonOf(today());
type Case = {
  name: string;
  path: string;
  // Text that is only there once the data is.
  content: string;
  // What it says when the backend has nothing. Pages about one thing answer 404 instead.
  empty?: string;
  loading: string;
  scenario?: Record<string, string>;
};
const PAGES: Case[] = [
  { name: 'home', path: '/?offseason=0', content: 'Last night’s scores', empty: 'No results yet this season.', loading: 'Loading scores' },
  { name: 'summer home', path: '/?offseason=1', content: 'Playoff scoring', empty: 'The Finals results aren’t available yet.', loading: 'Loading the season recap', scenario: { leaders: 'playoffs over' } },
  { name: 'scores', path: '/scores', content: 'Last night', empty: 'No results yet this season.', loading: 'Loading scores' },
  { name: 'an old day', path: '/scores?date=1997-06-11', content: 'Playoffs', empty: 'No games found for this week.', loading: 'Loading scores' },
  { name: 'box score', path: `/boxscore/${lastNightsGame()!.game_id}`, content: 'Points by period', loading: 'Loading this box score' },
  { name: 'leaders', path: '/players', content: 'All figures are per game.', empty: `Leaders for ${season} aren’t available yet.`, loading: 'Loading the league leaders' },
  { name: 'one stat', path: '/players?stat=PTS', content: 'All figures are per game.', empty: `Leaders for ${season} aren’t available yet.`, loading: 'Loading the league leaders' },
  { name: 'player', path: '/players/2544', content: 'Awards and honors', loading: 'Loading this player’s stats' },
  { name: 'standings', path: '/teams', content: 'Eastern Conference', empty: `Standings for ${season} aren’t available yet.`, loading: 'Loading the standings' },
  { name: 'team', path: '/teams/los-angeles-lakers', content: 'Latest results', empty: `Nothing is loaded for ${season} yet.`, loading: `Loading the ${season} season` },
  { name: 'news', path: '/news', content: 'Fixture story about the Lakers', empty: 'No NBA stories right now. Check back later today.', loading: 'Loading the news' },
];

for (const { name, path, content, empty, loading, scenario = {} } of PAGES) {
  test.describe(name, () => {
    test('shows its shape while the backend is slow, then the numbers', async ({ page, backend }) => {
      await backend.set({ all: 'held' });
      await page.goto(path, { waitUntil: 'commit' });
      await expect(page.locator('.skeleton').first()).toBeVisible();
      // The header works while the page waits.
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
      await expect(page.getByText(content).first()).toHaveCount(0);
      await backend.set(scenario);
      await expect(page.getByText(content).first()).toBeVisible();
      await expect(page.locator('.skeleton')).toHaveCount(0);
      await expect(page.getByText(WAKING)).toHaveCount(0);
      await checkPage(page);
    });

    if (empty) {
      test('says there is nothing yet when there is nothing', async ({ page, backend }) => {
        await backend.set({ all: 'empty' });
        await open(page, path);
        await expect(page.getByText(empty)).toBeVisible();
        await expect(page.getByText(/still loading|^Loading/)).toHaveCount(0);
        await expect(page.getByText(WAKING)).toHaveCount(0);
        await checkPage(page);
      });
    }

    test('says it is waiting when the backend is down, and fills in without a reload', async ({ page, backend }) => {
      await backend.set({ all: 'failed' });
      await open(page, path);
      await expect(page.getByText(loading, { exact: true })).toBeVisible();
      await expect(page.getByText(WAKING)).toBeVisible();
      if (empty) await expect(page.getByText(empty)).toHaveCount(0);
      await checkPage(page);
      await page.evaluate(() => { (window as { sameVisit?: boolean }).sameVisit = true; });
      await backend.set(scenario);
      await expect(page.getByText(content).first()).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(WAKING)).toHaveCount(0);
      expect(await page.evaluate(() => (window as { sameVisit?: boolean }).sameVisit)).toBe(true);
    });
  });
}

test('a slow name lookup still ends at the player', async ({ page, backend }) => {
  await backend.set({ all: 'held' });
  await page.goto('/players/luka-doncic', { waitUntil: 'commit' });
  await expect(page.getByRole('status', { name: 'Loading player' })).toBeVisible();
  await backend.set({});
  await expect(page).toHaveURL(/\/players\/1629029$/);
});

// One part failing must not hide the rest, be reported as empty, or stay missing.
for (const { path, part, rest, note, content } of [
  { path: '/?offseason=0', part: 'leaders', rest: 'Last night’s scores', note: 'Leaders are still loading.', content: 'Luka Dončić' },
  { path: '/?offseason=0', part: 'standings', rest: 'Last night’s scores', note: 'Standings are still loading.', content: 'East' },
  { path: '/teams', part: 'teamStats', rest: 'Eastern Conference', content: 'Team stats' },
  { path: '/players/2544', part: 'career', rest: 'LeBron James', note: 'The regular season stats are still loading.', content: 'Regular season stats by season' },
  { path: '/players/2544', part: 'gamelog', rest: 'Awards and honors', note: 'Loading the game log', content: 'Game log' },
  { path: '/players/2544', part: 'awards', rest: 'By season', content: 'ShAI career rating' },
  { path: '/teams/los-angeles-lakers', part: 'roster', rest: 'Latest results', note: 'Player stats are still loading.', content: 'LeBron James' },
  { path: '/teams/los-angeles-lakers', part: 'games', rest: 'Players', note: 'Results are still loading.', content: 'Latest results' },
  { path: '/teams/los-angeles-lakers', part: 'history', rest: 'Latest results', content: 'Past seasons' },
]) {
  test(`${path}: ${part} can fail alone and appear later`, async ({ page, backend }) => {
    await backend.set({ [part]: 'failed' });
    await open(page, path);
    const main = page.locator('main');
    const arrived = main.getByText(content, { exact: true }).or(main.getByRole('region', { name: content })).or(main.getByRole('heading', { name: content }));
    await expect(main.getByText(rest).first()).toBeVisible();
    if (note) await expect(main.getByText(note)).toBeVisible();
    else await expect(arrived).toHaveCount(0);
    await checkPage(page);
    await backend.set({});
    if (note) await expect(main.getByText(note)).toHaveCount(0, { timeout: 20_000 });
    await expect(arrived.first()).toBeVisible({ timeout: 20_000 });
  });
}

test.describe('a backend that never answers', () => {
  // The app's own limit is ten seconds, so once is enough.
  test.skip(({ isMobile }) => isMobile);

  test('is given up on, and the page offers to wait', async ({ page, backend }) => {
    await backend.set({ all: 'stalled' });
    await page.goto('/scores');
    await expect(page.getByText(WAKING)).toBeVisible({ timeout: 15_000 });
    await backend.set({ all: 'stalled' });
    await page.goto('/players/lebron-james');
    await expect(page.getByText('Loading this player’s stats')).toBeVisible({ timeout: 15_000 });
  });
});

// The backend asks for 30 seconds. Left to itself a page would try again after 2, 6 and 12.
for (const { path, part, others, notice, endpoint } of [
  { path: '/players/2544', part: 'all', notice: 'There have been a lot of requests in the last minute.', endpoint: '/v1/players/2544/info' },
  { path: '/scores', part: 'games', notice: 'There have been a lot of requests in the last minute.', endpoint: '/v1/games' },
  { path: '/?offseason=0', part: 'leaders', notice: 'Leaders are still loading.', endpoint: '/v1/league/leaders' },
  { path: '/?offseason=0', part: 'standings', notice: 'Standings are still loading.', endpoint: '/v1/league_standings' },
  { path: '/players/2544', part: 'playoffs', notice: 'LeBron James', endpoint: '/v1/players/2544/career' },
  { path: '/teams/los-angeles-lakers', part: 'roster', notice: 'Player stats are still loading.', endpoint: '/v1/players/stats' },
  // Two parts fail and only the second one names a wait.
  { path: '/teams/los-angeles-lakers?season=2005-06', part: 'roster', others: { games: 'failed' }, notice: 'There have been a lot of requests in the last minute.', endpoint: '/v1/players/stats' },
]) {
  test(`${path}: a limit on ${part} is waited out instead of hammered`, async ({ page, backend }) => {
    const asked = async () => (await backend.requests()).filter((request) => request.path === endpoint).length;
    await backend.set({ ...others, [part]: 'limited' });
    await page.clock.install();
    await open(page, path);
    await expect(page.getByRole('main').getByText(notice).first()).toBeVisible();
    const first = await asked();
    expect(first).toBeGreaterThan(0);
    await page.clock.runFor(25_000);
    await page.waitForLoadState('networkidle');
    expect(await asked()).toBe(first);
    await page.clock.runFor(10_000);
    await expect.poll(asked).toBeGreaterThan(first);
  });
}
