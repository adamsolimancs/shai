import type { Page } from '@playwright/test';

import { checkPage, expect, open, openSearch, searchBox as box, searchButton, sidewaysScroll, signIn, test, WAKING } from './app';
import { addDays, lastNightsGame, seasonOf, today } from './fixtures.mjs';

const season = seasonOf(today());
const lastSeason = seasonOf(addDays(today(), -365));
const main = (page: Page) => page.locator('main');
const cellsOf = (page: Page, row: string | RegExp) => page.getByRole('row', { name: row }).getByRole('cell').allInnerTexts();

test.beforeEach(async ({ backend }) => backend.set({}));

test.describe('addresses', () => {
  for (const [from, to] of [
    ['/players/lebron-james', '/players/2544'],
    ['/players/LeBron%20James', '/players/2544'],
    [`/players/${encodeURIComponent('Luka Dončić')}`, '/players/1629029'],
    ['/players/luka-doncic', '/players/1629029'],
    [`/players/${encodeURIComponent('nikola-đurišić')}`, '/players/1642365'],
    ['/teams/lal', '/teams/los-angeles-lakers'],
    ['/teams/Lakers', '/teams/los-angeles-lakers'],
    ['/teams/1610612747', '/teams/los-angeles-lakers'],
    ['/teams/Los%20Angeles%20Lakers', '/teams/los-angeles-lakers'],
    ['/teams/lakers?season=2005-06', '/teams/los-angeles-lakers?season=2005-06'],
    ['/teams/lakers?season=1950-51', '/teams/los-angeles-lakers'],
  ]) {
    test(`${decodeURIComponent(from)} moves for good to ${to}`, async ({ page }) => {
      const response = await page.request.get(from, { maxRedirects: 0 });
      expect([response.status(), response.headers().location]).toEqual([308, to]);
    });
  }

  // Broken encodings are in production.spec.ts: the development server treats them differently.
  for (const path of ['/players/nobody%20at%20all', '/players/LeBron%2520James', '/players/%20', '/players/99999999', '/teams/Seattle%20SuperSonics', '/boxscore/0022600422%20', '/boxscore/123']) {
    test(`${path} leads nowhere`, async ({ page }) => {
      expect((await open(page, path))?.status()).toBe(404);
      await expect(page.getByRole('main').getByRole('link').first()).toBeVisible();
      await checkPage(page);
    });
  }
});

test.describe('player', () => {
  test('a career averages each stat over the seasons that recorded it', async ({ page }) => {
    await open(page, '/players/76003');
    const columns = page.getByRole('region', { name: 'Regular season stats by season' }).getByRole('columnheader');
    await expect(columns).toHaveText(['Season', 'Team', 'GP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', 'FG%', 'FT%']);
    // Steals and blocks: 112 and 283 in the 81 games of 1973-74, unknown for the 76 before.
    expect((await cellsOf(page, /^1972-73/)).slice(1, 8)).toEqual(['76', '42.8', '30.2', '16.1', '5.0', '–', '–']);
    expect((await cellsOf(page, /^Career/)).slice(1, 8)).toEqual(['157', '43.3', '28.6', '15.3', '4.9', '1.4', '3.5']);
    await expect(page.getByText('The league didn’t record steals and blocks in some of these seasons. Career figures count only the seasons that have them.')).toBeVisible();
    await page.getByRole('button', { name: 'Totals' }).press('Enter');
    expect((await cellsOf(page, /^Career/)).slice(1, 8)).toEqual(['157', '6,802', '4,483', '2,402', '765', '112', '283']);
    await page.getByRole('button', { name: 'Per game' }).press('Space');
    expect((await cellsOf(page, /^Career/))[3]).toBe('28.6');
    await checkPage(page);
  });

  test('a club that no longer exists is a name, not a link', async ({ page }) => {
    await open(page, '/players/76876');
    await expect(page.getByRole('row', { name: /^1949-50 INO 64 23\.4 2\.5/ })).toBeVisible();
    await expect(main(page).getByRole('link')).toHaveCount(0);
    await expect(main(page)).not.toContainText('Bucks');
    await checkPage(page);
  });

  test('a released player keeps his last season but has no club', async ({ page }) => {
    await open(page, '/players/1700001');
    const header = main(page).locator('header');
    await expect(header).toContainText('Guard');
    await expect(header).not.toContainText(/Lakers|No\. 7/);
    await expect(header.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('row', { name: new RegExp(`^${season} LAL 10`) })).toBeVisible();
    await checkPage(page);
  });

  test('a player who has not played yet has a club and no numbers', async ({ page }) => {
    await open(page, '/players/1700002');
    await expect(main(page).locator('header').getByRole('link', { name: 'Denver Nuggets' })).toBeVisible();
    await expect(main(page).locator('header')).toContainText('Rookie');
    await expect(page.getByText('No regular season games on record.')).toBeVisible();
    for (const heading of ['Game log', `${season} season`, 'Awards and honors', 'ShAI career rating']) await expect(page.getByRole('heading', { name: heading })).toHaveCount(0);
    await expect(page.getByText(WAKING)).toHaveCount(0);
    await checkPage(page);
  });

  test('the game log changes with its menus, by keyboard, and back undoes it', async ({ page }) => {
    await open(page, '/players/2544');
    const log = page.getByRole('region', { name: 'Game log' }).getByRole('row');
    await expect(log).toHaveCount(3);
    const [seasons, games] = [page.getByRole('combobox', { name: 'Season' }), page.getByRole('combobox', { name: 'Games' })];
    const loads: string[] = [];
    page.on('request', request => { if (request.url().includes(`season=${lastSeason}`)) loads.push(request.url()); });
    await seasons.focus();
    await page.keyboard.type(lastSeason);
    // The menu shows the choice at once, so the rest of the keys do not choose it again.
    await expect(seasons).toHaveValue(lastSeason);
    await expect(page).toHaveURL(`/players/2544?season=${lastSeason}`);
    expect(loads).toHaveLength(1);
    // Ten rows until asked for the rest.
    await expect(log.locator('visible=true')).toHaveCount(11);
    const more = page.getByRole('button', { name: 'Show all 14 games' });
    await more.press('Enter');
    await expect(log.locator('visible=true')).toHaveCount(15);
    await page.getByRole('button', { name: 'Show fewer' }).press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'false');

    await games.selectOption('Playoffs');
    await expect(page).toHaveURL(new RegExp('type=playoffs'));
    await expect(log).toHaveCount(6);
    await checkPage(page);
    await page.goBack();
    await expect(games).toHaveValue('regular');
    // Rows past the tenth are hidden again.
    await expect(log).toHaveCount(11);
    await open(page, `/players/2544?season=${season}&type=playoffs`);
    await expect(page.getByText(`No ${season} playoff games on record.`)).toBeVisible();
  });

  test('a career rating needs the awards behind it', async ({ page, backend }) => {
    await open(page, '/players/2544');
    await expect(page.getByRole('heading', { name: 'ShAI career rating' })).toBeVisible();
    await backend.set({ awards: 'empty' });
    await open(page, '/players/2544');
    await expect(page.getByRole('heading', { name: 'By season' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'ShAI career rating' })).toHaveCount(0);
  });
});

test.describe('leaders', () => {
  test('one list by season, games and category', async ({ page }) => {
    await open(page, '/players?stat=PTS');
    const table = page.getByRole('region', { name: 'Points leaders' });
    await expect(table.getByRole('row', { name: /LeBron James/ })).toBeVisible();
    await page.getByRole('combobox', { name: 'Season' }).selectOption('2000-01');
    await expect(page).toHaveURL(/\?stat=PTS&season=2000-01$/);
    // The old season has no blocks at all, and one player's rebounds are not known.
    await expect(table.getByRole('columnheader')).toHaveText(['Player', 'Points', 'Team', 'GP', 'MIN', 'REB', 'AST', 'STL']);
    expect(await cellsOf(page, /Vince Carter/)).toEqual(['30.1', 'TOR', '28', '35.2', '–', '3.9', '1.5']);
    await expect(table.getByRole('link', { name: 'PHI' })).toHaveAttribute('href', '/teams/philadelphia-76ers?season=2000-01');
    await checkPage(page);

    await page.getByRole('combobox', { name: 'Games' }).selectOption('Playoffs');
    await expect(page).toHaveURL(/season=2000-01&type=playoffs$/);
    await expect(table.getByRole('row', { name: /Allen Iverson/ })).toContainText('40.5');
    const categories = page.getByRole('navigation', { name: 'Categories' });
    await expect(categories.getByRole('link', { name: 'Points' })).toHaveAttribute('aria-current', 'page');
    await categories.getByRole('link', { name: 'Steals' }).press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Steals leaders' })).toBeVisible();
    await expect(page).toHaveURL(/stat=STL&season=2000-01&type=playoffs$/);
    await categories.getByRole('link', { name: 'All categories' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'League leaders' })).toBeVisible();
    await expect(page).toHaveURL(/\/players\?season=2000-01&type=playoffs$/);
  });

  test('playoffs that have not happened are not called an outage', async ({ page }) => {
    await open(page, '/players?type=playoffs');
    await expect(page.getByText(`No leaders for the ${season} playoffs yet.`)).toBeVisible();
    await expect(page.getByText(WAKING)).toHaveCount(0);
  });

  test('a list or season that does not exist falls back to one that does', async ({ page }) => {
    await open(page, '/players?stat=DUNKS&season=1950-51&type=summer');
    await expect(page.getByRole('heading', { level: 1, name: 'League leaders' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Season' })).toHaveValue(season);
    await expect(page.getByRole('combobox', { name: 'Games' })).toHaveValue('regular');
  });
});

test.describe('teams', () => {
  test('the season can be chosen by keyboard', async ({ page }) => {
    await open(page, '/teams');
    await page.getByLabel('Season').focus();
    await page.keyboard.type('2005');
    await expect(page).toHaveURL(/\/teams\?season=2005-06$/);
    await expect(page.getByLabel('Season')).toBeFocused();
    await expect(page.getByRole('link', { name: 'SuperSonics', exact: true })).toBeVisible();
    // The play-in did not exist, and nobody kept these for old seasons.
    await expect(page.getByText(/The heavier lines mark/)).toHaveCount(0);
    for (const name of ['L10', 'Streak']) await expect(page.getByRole('columnheader', { name })).toHaveCount(0);
    await checkPage(page);
    await open(page, '/teams?season=2020-21');
    await expect(page.getByText(/The heavier lines mark/)).toBeVisible();
  });

  test('team stats sort by keyboard', async ({ page }) => {
    await open(page, '/teams');
    const table = page.getByRole('region', { name: 'Team stats per game' });
    const first = table.getByRole('rowheader').first();
    await expect(first).toContainText('Thunder');
    const points = table.getByRole('button', { name: 'Sort by points per game' });
    await points.press('Enter');
    await expect(table.locator('th[aria-sort="descending"]')).toContainText('PTS');
    await points.press('Space');
    await expect(table.locator('th[aria-sort="ascending"]')).toContainText('PTS');
    await expect(first).toContainText('Bulls');
  });

  for (const [slug, year, name] of [
    ['brooklyn-nets', '2005-06', 'New Jersey Nets'],
    ['memphis-grizzlies', '1996-97', 'Vancouver Grizzlies'],
  ]) {
    test(`${name}: the same nickname in another city`, async ({ page }) => {
      await open(page, `/teams/${slug}?season=${year}`);
      await expect(page.getByText(`As the ${name}`)).toBeVisible();
      await checkPage(page);
      await open(page, `/teams?season=${year}`);
      const row = page.getByRole('region', { name: /Conference/ }).getByRole('rowheader', { name: name.split(' ').at(-1)! });
      await expect(row.getByRole('link')).toHaveAttribute('href', `/teams/${slug}?season=${year}`);
      // Letters stand in for the logo, which belongs to the new city.
      await expect(row.locator('img')).toHaveCount(0);
    });
  }

  test('a past season: every game, the years before the move, and the franchise’s facts', async ({ page }) => {
    await open(page, '/teams/oklahoma-city-thunder?season=2005-06');
    const all = page.getByText('All 12 games of 2005-06');
    await expect(page.getByRole('region', { name: 'Season schedule' })).toBeHidden();
    await all.focus();
    await page.keyboard.press('Enter');
    const schedule = page.getByRole('region', { name: 'Season schedule' });
    await expect(schedule.getByRole('row')).toHaveCount(13);
    await expect(schedule.getByRole('row', { name: /Dec 10/ })).toContainText('85-90 OT');

    const past = page.getByRole('region', { name: 'Past seasons' }).getByRole('row');
    await expect(past.locator('visible=true')).toHaveCount(11);
    await page.getByRole('button', { name: /^Show all \d+ seasons$/ }).click();
    await expect(past.filter({ hasText: '2007-08' })).toContainText('Seattle SuperSonics');
    await expect(past.filter({ hasText: '2008-09' })).not.toContainText('Seattle');
    await expect(page.getByText('1 (1980)')).toBeVisible();
    await checkPage(page);
  });
});

test.describe('scores', () => {
  test('a typed date can be finished before it opens', async ({ page }) => {
    await open(page, '/scores');
    const field = page.getByLabel('Go to a date');
    await field.focus();
    // Slow enough for a page to open between two keys, as it did after the month.
    await page.keyboard.type('06111997', { delay: 150 });
    await expect(field).toBeFocused();
    await expect(page).toHaveURL(/\/scores$/);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Wednesday, June 11, 1997' })).toBeVisible();
    await expect(page.getByRole('link', { name: /Bulls 90, Jazz 88/ })).toBeVisible();
    await page.getByRole('link', { name: 'Today', exact: true }).press('Enter');
    await expect(page).toHaveURL(/\/scores$/);
  });

  test('the first month with box scores can be opened, and nothing before it', async ({ page }) => {
    await open(page, '/scores');
    await page.getByLabel('Go to a date').fill('1996-11-01');
    await expect(page.getByRole('heading', { level: 1, name: 'Friday, November 1, 1996' })).toBeVisible();
    await open(page, '/scores?date=1996-09-30');
    await expect(page).toHaveURL(/\/scores$/);
  });

  test('a postponed game has no score and no box score', async ({ page }) => {
    await open(page, '/scores?date=2005-11-15');
    await expect(main(page).getByRole('listitem').filter({ hasText: 'Postponed' })).toHaveCount(1);
    await expect(main(page).getByRole('link', { name: /Box score/ })).toHaveCount(2);
    await expect(page.getByRole('link', { name: /Nets 99, SuperSonics 104/ })).toBeVisible();
    await checkPage(page);
  });

  test('a day off points to the next games', async ({ page, backend }) => {
    await backend.set({ games: 'none today' });
    for (const path of ['/scores', '/?offseason=0']) {
      await open(page, path);
      await expect(page.getByRole('heading', { name: 'Last night’s scores' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Tomorrow’s games' })).toBeVisible();
      await checkPage(page);
    }
  });

  test('a schedule that is not loaded is not called a day off', async ({ page, backend }) => {
    await backend.set({ games: 'no schedule' });
    for (const path of ['/scores', '/?offseason=0']) {
      await open(page, path);
      await expect(page.getByText('The schedule for the coming days isn’t available yet.')).toBeVisible();
    }
    await open(page, `/scores?date=${addDays(today(), 1)}`);
    await expect(page.getByText('The schedule for this day isn’t available yet.')).toBeVisible();
    await expect(page.getByRole('link', { name: /no games$/ })).toHaveCount(0);
  });
});

test('the season recap rounds like every other page and does not call a tie a lead', async ({ page, backend }) => {
  await backend.set({ leaders: 'playoffs over', games: 'finals tied' });
  await open(page, '/?offseason=1');
  await expect(page.getByText(/(Knicks|Nuggets) are tied with the (Knicks|Nuggets) 1-1/)).toBeVisible();
  const scorers = page.locator('section', { has: page.getByRole('heading', { name: 'Playoff scoring' }) }).getByRole('listitem');
  await expect(scorers.first()).toHaveText(/30\.2$/);
  await checkPage(page);
});

test.describe('box score', () => {
  test('a result without its players says so', async ({ page }) => {
    await open(page, '/boxscore/0020500101');
    await expect(page.getByRole('heading', { level: 1, name: 'Heat 95, Bulls 101' })).toBeAttached();
    await expect(page.getByText('Player stats for this game aren’t available yet.')).toBeVisible();
    await expect(page.getByText('Officials: Fixture Official, Second Official')).toBeVisible();
    await expect(main(page)).not.toContainText('fans');
    await expect(page.getByRole('table')).toHaveCount(0);
    await checkPage(page);
  });

  test('a club under its old name leads to its page for that season', async ({ page }) => {
    await open(page, '/boxscore/0020500210');
    const header = page.getByRole('main').getByRole('link', { name: 'SuperSonics' }).first();
    await expect(header).toHaveAttribute('href', '/teams/oklahoma-city-thunder?season=2005-06');
    await checkPage(page);
  });

  test('totals leave out what does not add up', async ({ page }) => {
    await open(page, `/boxscore/${lastNightsGame()!.game_id}`);
    const box = page.getByRole('region', { name: 'Lakers box score', exact: true });
    await expect(box.getByRole('columnheader').last()).toHaveText('+/−');
    const totals = await box.getByRole('row', { name: /^Total/ }).getByRole('cell').allInnerTexts();
    expect(totals.at(0)).toBe('');
    expect(totals.at(1)).toBe('110');
    expect(totals.at(-1)).toBe('');
    // The main menu shows where a box score belongs.
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Scores' })).toHaveAttribute('aria-current', 'true');
  });
});

test('stats search reads the last few days from the backend and answers questions', async ({ page, backend }) => {
  await open(page, '/stats-search');
  expect((await backend.requests()).map(({ path }) => path)).toContain('/v1/slates/recent');
  const answers = page.locator('ol').getByRole('listitem');
  await expect(answers).toHaveText(['Jayson Tatum, BOS40 pts, 38 min, +15.0 vs. 25.0 avg', 'Fixture Guard, NYK12 pts, 31 min, 0.0 vs. 12.0 avg', 'LeBron James, LAL25 pts, 35 min, −0.6 vs. 25.7 avg']);
  await checkPage(page);
  const question = page.getByLabel('Ask about this day’s games');
  await question.fill('Top scorers under 30 minutes');
  await question.press('Enter');
  await expect(answers).toHaveText(['Fixture Newcomer, BOS9 pts, 12 min']);
  await page.getByLabel('Ask about this day’s games').fill('Who had the most assists?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText('Try one of the sample questions about scoring, minutes, or final scores.')).toBeVisible();
  await expect(page.getByRole('row', { name: /^Fixture Reserve/ })).toContainText('Did not play');
  await page.getByRole('navigation', { name: 'Days' }).getByRole('link').nth(1).click();
  await expect(page.getByRole('heading', { name: 'Nuggets 101, Thunder 120' })).toBeVisible();

  await backend.set({ slates: 'empty' });
  await open(page, '/stats-search');
  await expect(page.getByText('There are no box scores yet.')).toBeVisible();
  await backend.set({ slates: 'failed' });
  await open(page, '/stats-search');
  await expect(page.getByText(WAKING)).toBeVisible();
});

test.describe('theme', () => {
  // What the page looked like at the moment its first content arrived, before React.
  const themeAtFirstPaint = async (page: Page) => {
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        if (!document.body) return;
        observer.disconnect();
        queueMicrotask(() => { (window as { firstTheme?: string }).firstTheme = document.documentElement.dataset.theme ?? 'not set'; });
      }).observe(document, { childList: true, subtree: true });
    });
  };
  const firstTheme = (page: Page) => page.evaluate(() => (window as { firstTheme?: string }).firstTheme);

  test('is dark from the first paint for a visitor who prefers dark', async ({ page }) => {
    await themeAtFirstPaint(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await open(page, '/scores');
    expect(await firstTheme(page)).toBe('dark');
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
  });

  test('a saved choice wins over the system, from the first paint', async ({ page }) => {
    await themeAtFirstPaint(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page, '/scores');
    await page.getByRole('button', { name: 'Switch to dark mode' }).press('Enter');
    await page.getByRole('dialog', { name: 'Remember theme' }).getByRole('button', { name: 'Remember' }).press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    expect(await firstTheme(page)).toBe('dark');
  });

  test('nothing is saved for a visitor who says no', async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await open(page, '/scores');
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await page.getByRole('button', { name: 'No thanks' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await context.cookies()).filter(({ name }) => name.startsWith('shai'))).toEqual([]);
    await open(page, '/teams');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // And it is not asked again.
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test('the keyboard can skip the header', async ({ page }) => {
  await open(page, '/scores');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(main(page)).toBeFocused();
});

test('search works with Enter alone, before or without suggestions', async ({ page, backend }) => {
  await backend.set({ search: 'failed' });
  await open(page, '/news');
  const input = await openSearch(page);
  await input.fill('Lakers');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/teams\/los-angeles-lakers$/);
  await expect(input).toBeHidden();
  await openSearch(page);
  await input.fill('Luka Dončić');
  await input.press('Enter');
  await expect(page).toHaveURL(/\/players\/1629029$/);
});

test.describe('the search box', () => {
  const button = searchButton;

  test('is at the top of the home page, above the scores, in every season', async ({ page }) => {
    for (const [path, below] of [['/?offseason=0', 'Last night’s scores'], ['/?offseason=1', `${season} season recap`]]) {
      await open(page, path);
      await expect(page.getByRole('heading', { level: 1, name: 'Ask anything about basketball' })).toBeVisible();
      await expect(button(page)).toHaveCount(0);
      const [search, scores] = [await box(page).boundingBox(), await page.getByRole('heading', { name: below }).boundingBox()];
      expect(search!.y + search!.height).toBeLessThan(scores!.y);
      // Nobody has to scroll to find out that the scores are there.
      expect(scores!.y + scores!.height).toBeLessThan(844);
    }
    await box(page).fill('LeBron');
    await page.getByRole('option', { name: /LeBron James/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
    await expect(button(page)).toBeVisible();
  });

  test('types examples until it is used, and none of them is ever asked or searched for', async ({ page, backend }) => {
    const sent = async () => (await backend.requests()).map(({ path }) => path).filter(path => /assistant|search/.test(path));
    await open(page, '/?offseason=0');
    const hint = page.locator('[data-hint]');
    const first = await hint.textContent();
    await expect(hint).not.toHaveText(first!, { timeout: 10_000 });
    await expect(box(page)).toHaveValue('');
    // The row under the field belongs to it.
    await page.getByText('Ask ShAI, or search the site').click();
    await expect(box(page)).toBeFocused();
    await expect(hint).toHaveCount(0);
    await box(page).press('Enter');
    await expect(page).toHaveURL(/offseason=0$/);
    expect(await sent()).toEqual([]);
    await box(page).fill('how do the playoffs work');
    await page.getByRole('button', { name: 'Ask or search' }).click();
    await expect(page).toHaveURL(/\/ask/);
    // What was typed is asked, once, which shows that a question would have been seen above.
    await expect.poll(sent, { timeout: 15_000 }).toContain('/v1/assistant/turns');
    expect((await sent()).filter(path => path.includes('assistant'))).toHaveLength(1);
  });

  test('keeps the examples still for people who asked for less motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, '/?offseason=0');
    const hint = page.locator('[data-hint]');
    const first = await hint.textContent();
    await page.waitForTimeout(3_500);
    await expect(hint).toHaveText(first!);
  });

  test('opens from the header elsewhere, and gives the focus back when closed', async ({ page }) => {
    const list = page.getByRole('listbox', { name: 'Search suggestions' });
    await open(page, '/teams');
    await expect(box(page)).toBeHidden();
    await button(page).press('Enter');
    await expect(box(page)).toBeFocused();
    await box(page).fill('LeBron');
    await expect(list).toBeVisible();
    // The first Escape closes the list, the second the dialog.
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await expect(box(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(box(page)).toBeHidden();
    await expect(button(page)).toBeFocused();

    await button(page).click();
    await page.getByRole('button', { name: 'Close search' }).click();
    await expect(box(page)).toBeHidden();
    await button(page).click();
    await page.mouse.click(5, page.viewportSize()!.height - 5);
    await expect(box(page)).toBeHidden();
    await expect(page).toHaveURL(/\/teams$/);
  });

  test('has a shortcut that stays out of the way of typing', async ({ page }) => {
    await open(page, '/scores');
    for (const key of ['/', 'Control+k', 'Meta+k']) {
      await page.keyboard.press(key);
      await expect(box(page), key).toBeFocused();
      await expect(box(page)).toHaveValue('');
      await page.keyboard.press('Escape');
      await expect(box(page)).toBeHidden();
    }
    await page.getByLabel('Go to a date').focus();
    await page.keyboard.press('/');
    await page.keyboard.press('Control+k');
    await expect(box(page)).toBeHidden();

    await open(page, '/?offseason=0');
    await page.keyboard.press('/');
    await expect(box(page)).toBeFocused();
    await page.keyboard.type('1/2');
    await expect(box(page)).toHaveValue('1/2');
  });
});

test.describe('the search box before the page is live', () => {
  // As on a slow connection, where the page can be read long before its scripts run.
  test.use({ javaScriptEnabled: false });
  test('gets the example out of the way of what is typed', async ({ page }) => {
    await page.goto('/?offseason=0');
    const hint = page.locator('[data-hint]');
    await expect(hint).toBeVisible();
    await box(page).fill('LeBron James');
    await page.getByRole('heading', { level: 1 }).click();
    await expect(box(page)).not.toBeFocused();
    await expect(hint).toBeHidden();
    await box(page).fill('');
    await expect(hint).toBeHidden();
    await box(page).blur();
    await expect(hint).toBeVisible();
  });
});

test.describe('who played best', () => {
  const link = (page: Page) => page.getByRole('link', { name: 'Ask AI who played best' });

  test('can be asked once every box score of the night is in', async ({ page, backend }) => {
    await open(page, '/?offseason=0');
    await expect(link(page)).toHaveAttribute('href', /^\/ask\?q=Who\+had\+the\+best\+game\+on\+/);
    // The scores come first and the players' lines hours later.
    await backend.set({ slates: 'one missing' });
    await open(page, '/?offseason=0');
    await expect(page.getByRole('link', { name: 'Show more games' })).toBeVisible();
    await expect(link(page)).toHaveCount(0);
  });

  test('never holds up the scores', async ({ page, backend }) => {
    await backend.set({ slates: 'held' });
    await page.goto('/?offseason=0', { waitUntil: 'commit' });
    await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toBeVisible();
    await expect(link(page)).toHaveCount(0);
    await backend.set({});
    await expect(link(page)).toBeVisible();
  });
});

test('a long name does not break the header', async ({ page, context, baseURL }) => {
  await signIn(context, baseURL!, { sub: 'google:1', name: 'Bartholomew Fan', email: 'fixture@example.com', provider: 'google' });
  for (const width of [320, 360, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await open(page, '/teams');
    const header = page.getByRole('banner');
    const account = header.getByRole('link', { name: 'Bartholomew' });
    await expect(account).toBeVisible();
    expect(await sidewaysScroll(page), `${width}`).toBeLessThanOrEqual(0);
    const boxes = await Promise.all([header.getByRole('link', { name: 'ShAI home' }), searchButton(page), account].map(async item => (await item.boundingBox())!));
    // One row, inside the page.
    const middles = boxes.map(({ y, height }) => y + height / 2);
    expect(Math.max(...middles) - Math.min(...middles), `${width}`).toBeLessThan(2);
    expect(boxes[2].x + boxes[2].width, `${width}`).toBeLessThanOrEqual(width - 16);
    // Only the narrowest phones have to cut it short.
    if (width >= 390) expect(await account.locator('span').evaluate(name => name.scrollWidth - name.clientWidth), `${width}`).toBeLessThanOrEqual(0);
  }
});

test('no page scrolls sideways on the smallest phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/?offseason=0', '/?offseason=1', '/scores', `/boxscore/${lastNightsGame()!.game_id}`, '/teams', '/teams/los-angeles-lakers', '/players', '/players?stat=PTS', '/players/2544', '/news', '/ask', '/ask?q=Compare+them', '/signin', '/logout', '/stats-search', '/nope']) {
    await open(page, path);
    expect(await sidewaysScroll(page), path).toBeLessThanOrEqual(0);
  }
});
