import type { Page } from '@playwright/test';

import { checkPage, expect, open, test, WAKING } from './app';
import { lowContrastText } from './contrast';

const PLAYER = 'https://www.youtube-nocookie.com';
const home = '/?offseason=0';
const videoButtons = (page: Page) => page.getByRole('main').getByRole('button', { name: /^Play / });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

// Stands in for YouTube's player: it waits to be greeted, then reports what the real one does.
async function fakePlayer(page: Page, events: { event: string; info?: unknown }[]) {
  const asked: string[] = [];
  await page.route(`${PLAYER}/**`, route => {
    asked.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: `<body>player<script>
      addEventListener('message', ({ data, source, origin }) => {
        if (window.greeted || JSON.parse(data).event !== 'listening') return;
        window.greeted = true;
        for (const event of ${JSON.stringify(events)}) source.postMessage(JSON.stringify(event), origin);
      });</script>` });
  });
  return asked;
}
const PLAYS = [{ event: 'onReady' }, { event: 'infoDelivery', info: { playerState: 1 } }];

test.beforeEach(async ({ backend }) => backend.set({}));

test.describe('videos', () => {
  test('are listed with clean titles, and nothing from YouTube’s player loads before a press', async ({ page }) => {
    const asked = await fakePlayer(page, PLAYS);
    await open(page, '/videos');
    await expect(videoButtons(page)).toHaveText([/LeBron James takes over late$/, /CELTICS at LAKERS \| FULL GAME HIGHLIGHTS$/, /Fixture show <i>one<\/i>$/, /Fixture show two$/, /Fixture show three$/]);
    await expect(page.getByText(/^NBA on ESPN, (\d+ hours?|1 day) ago$/)).toBeVisible();
    await expect(page.getByText('broken id')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Videos' })).toHaveAttribute('aria-current', 'page');
    expect(asked).toEqual([]);
    await checkPage(page);
  });

  test('play on the page by keyboard, and give the focus back', async ({ page }) => {
    const asked = await fakePlayer(page, PLAYS);
    await open(page, '/videos');
    const button = videoButtons(page).nth(1);
    await button.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'CELTICS at LAKERS | FULL GAME HIGHLIGHTS' });
    await expect(dialog.getByTitle('CELTICS at LAKERS | FULL GAME HIGHLIGHTS')).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Watch on YouTube' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=fixture-v02');
    expect(asked.map(url => new URL(url).pathname)).toEqual(['/embed/fixture-v02']);
    await checkPage(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // A player left behind would go on talking.
    await expect(page.locator('iframe')).toHaveCount(0);
    await expect(button).toBeFocused();
    await button.click();
    await page.mouse.click(3, 3);
    await expect(dialog).toBeHidden();
  });

  test('a video its owner keeps on YouTube never shows a dead player', async ({ page }) => {
    // The real player says it is ready first and refuses right after.
    await fakePlayer(page, [{ event: 'onReady' }, { event: 'onError', info: 150 }]);
    await open(page, '/videos');
    await videoButtons(page).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toHaveText('This video only plays on YouTube.');
    await expect(page.locator('iframe')).toHaveCount(0);
    await expect(dialog.getByRole('link', { name: 'Watch on YouTube' })).toBeVisible();
    await checkPage(page);
    await dialog.getByRole('button', { name: 'Close video' }).click();
    // From now on its card leads straight there.
    const link = page.getByRole('main').getByRole('link', { name: 'LeBron James takes over late' });
    await expect(link).toHaveAttribute('href', 'https://www.youtube.com/watch?v=fixture-v01');
    await expect(link).toBeFocused();
    await expect(page.getByText('Plays on YouTube')).toHaveCount(1);
    await expect(videoButtons(page)).toHaveCount(4);
  });

  test('a player that never answers is taken away too, and one that waits for a press is shown', async ({ page }) => {
    await fakePlayer(page, []);
    await open(page, '/videos');
    await page.clock.install();
    await videoButtons(page).first().click();
    const status = page.getByRole('dialog').getByRole('status');
    await expect(status).toHaveText('Loading video');
    await page.clock.runFor(12_500);
    await expect(status).toHaveText('The player didn’t load.');
    await expect(page.locator('iframe')).toHaveCount(0);
    await page.getByRole('button', { name: 'Close video' }).click();
    // It may work next time, so the card still plays.
    await expect(videoButtons(page)).toHaveCount(5);

    await page.unroute(`${PLAYER}/**`);
    await fakePlayer(page, [{ event: 'onReady' }]);
    await videoButtons(page).first().click();
    await expect(async () => {
      await page.clock.runFor(500);
      await expect(status).toHaveCount(0, { timeout: 100 });
    }).toPass();
    await expect(page.locator('iframe')).toBeVisible();
  });

  test('a picture that does not load leaves the words', async ({ page }) => {
    await page.route('https://i.ytimg.com/**', route => route.fulfill({ status: 200, contentType: 'image/jpeg', body: 'broken' }));
    await open(page, '/videos');
    await expect(page.getByRole('main').locator('img')).toHaveCount(0);
    await expect(videoButtons(page)).toHaveCount(5);
    const card = page.getByRole('main').getByRole('listitem').first();
    expect((await card.boundingBox())!.height).toBeLessThan(80);
    await checkPage(page);
  });

  test('empty, slow and down are different', async ({ page, backend }) => {
    await backend.set({ videos: 'held' });
    await page.goto('/videos', { waitUntil: 'commit' });
    await expect(page.getByRole('status', { name: 'Loading videos' })).toBeVisible();
    await backend.set({ videos: 'empty' });
    await expect(page.getByText('No videos right now. Check back later today.')).toBeVisible();
    await expect(page.getByText(WAKING)).toHaveCount(0);
    await backend.set({ videos: 'failed' });
    await open(page, '/videos');
    await expect(page.getByText('Loading the videos', { exact: true })).toBeVisible();
    await checkPage(page);
    await backend.set({});
    await expect(videoButtons(page).first()).toBeVisible({ timeout: 20_000 });
  });
});

test.describe('news', () => {
  test('leads with the newest story and shows text from outside as text', async ({ page }) => {
    await open(page, '/news');
    await expect(page.getByRole('main').getByRole('heading', { level: 2 }).first()).toHaveText('Fixture story about the Lakers');
    await expect(page.getByRole('link', { name: 'What Luka Dončić <b>said</b> about LeBron James' })).toBeVisible();
    await expect(page.getByText('Hockey story')).toHaveCount(0);
    await checkPage(page);
  });

  test('can be narrowed to one team, by keyboard, in the address', async ({ page }) => {
    await open(page, '/news');
    const menu = page.getByRole('combobox', { name: 'Team' });
    // Only teams there is something to read about.
    await expect(menu.getByRole('option')).toHaveText(['All teams', 'Los Angeles Lakers', 'Miami Heat']);
    await menu.focus();
    await page.keyboard.type('Miami');
    await expect(page).toHaveURL('/news?team=miami-heat');
    await expect(page.getByRole('heading', { level: 1, name: 'Heat news' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Heat guard returns to practice' })).toBeVisible();
    await expect(page.getByText('Turning Up the Heat')).toHaveCount(0);
    await expect(menu).toBeFocused();
    await checkPage(page);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'NBA news' })).toBeVisible();
    await expect(menu).toHaveValue('');
  });

  test('a team nobody wrote about says so, and a team that does not exist is ignored', async ({ page, backend }) => {
    await open(page, '/news?team=utah-jazz');
    await expect(page.getByText('No recent stories mention the Jazz.')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Team' })).toHaveValue('utah-jazz');
    await open(page, '/news?team=nobody&team=x');
    await expect(page.getByRole('heading', { level: 1, name: 'NBA news' })).toBeVisible();
    await backend.set({ news: 'empty' });
    await open(page, '/news?team=utah-jazz');
    await expect(page.getByText('No NBA stories right now. Check back later today.')).toBeVisible();
  });
});

test.describe('home', () => {
  for (const [path, headings] of [
    [home, ['Last night’s scores', 'League leaders', 'Headlines', 'Videos', 'Standings']],
    ['/?offseason=1', ['NBA Finals', 'Season leaders', 'Headlines', 'Videos', 'Standings']],
  ] as const) {
    test(`${path}: everything in its order`, async ({ page }) => {
      await open(page, path);
      await expect(section(page, 'Videos').getByRole('button', { name: /^Play / })).toHaveCount(4);
      const tops = await Promise.all(headings.map(async name => (await page.getByRole('heading', { name, exact: true }).boundingBox())!));
      const wide = page.viewportSize()!.width > 1000;
      tops.slice(1).forEach((box, index) => {
        if (wide && headings[index + 1] === 'Videos') expect(Math.abs(box.y - tops[index].y)).toBeLessThan(2);
        else expect(box.y).toBeGreaterThan(tops[index].y);
      });
      await checkPage(page);
    });
  }

  test('the scores do not wait for news or videos, and neither leaves a hole', async ({ page, backend }) => {
    await backend.set({ news: 'held', videos: 'held' });
    await page.goto(home, { waitUntil: 'commit' });
    await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Standings' })).toBeVisible();
    await backend.set({ videos: 'failed' });
    await open(page, home);
    await expect(section(page, 'Headlines')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Videos' })).toHaveCount(0);
    const [news, standings] = [await section(page, 'Headlines').boundingBox(), await section(page, 'Standings').boundingBox()];
    expect(news!.width).toBeCloseTo(standings!.width, 0);
    await expect(page.getByText(WAKING)).toHaveCount(0);
    await backend.set({ videos: 'empty', news: 'failed' });
    await open(page, home);
    await expect(section(page, 'Standings')).toBeVisible();
    for (const name of ['Videos', 'Headlines']) await expect(page.getByRole('heading', { name })).toHaveCount(0);
    await checkPage(page);
  });
});

test.describe('in the news', () => {
  test('a player’s stories and videos name that player', async ({ page }) => {
    await open(page, '/players/2544');
    await expect(section(page, 'In the news').getByRole('link')).toHaveText(['What Luka Dončić <b>said</b> about LeBron James']);
    await expect(section(page, 'In the news').getByRole('button', { name: 'Play LeBron James takes over late' })).toBeVisible();
    await checkPage(page);
  });

  test('a team’s lead to the rest of its news, and an old season has none', async ({ page }) => {
    await open(page, '/teams/los-angeles-lakers');
    const news = section(page, 'In the news');
    await expect(news.getByRole('link', { name: 'Fixture story about the Lakers' })).toBeVisible();
    await expect(news.getByRole('button', { name: /CELTICS at LAKERS/ })).toBeVisible();
    await checkPage(page);
    await news.getByRole('link', { name: 'All Lakers news' }).click();
    await expect(page).toHaveURL('/news?team=los-angeles-lakers');
    await expect(page.getByRole('heading', { level: 1, name: 'Lakers news' })).toBeVisible();
    await open(page, '/teams/los-angeles-lakers?season=2005-06');
    await expect(page.getByRole('heading', { name: 'Past seasons' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'In the news' })).toHaveCount(0);
  });

  test('is not mentioned when there is nothing, or when it cannot load', async ({ page, backend }) => {
    for (const [path, state, ready] of [
      ['/teams/oklahoma-city-thunder', {}, 'Past seasons'],
      ['/players/2544', { news: 'failed', videos: 'failed' }, 'Awards and honors'],
      ['/teams/los-angeles-lakers', { news: 'failed', videos: 'empty' }, 'Past seasons'],
    ] as const) {
      await backend.set(state);
      await open(page, path);
      await expect(page.getByRole('heading', { name: ready })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'In the news' })).toHaveCount(0);
      await expect(page.getByText(WAKING)).toHaveCount(0);
    }
    // The page does not wait for them either.
    await backend.set({ news: 'held', videos: 'held' });
    await page.goto('/players/2544', { waitUntil: 'commit' });
    await expect(page.getByRole('heading', { name: 'Awards and honors' })).toBeVisible();
    await backend.set({});
    await expect(page.getByRole('heading', { name: 'In the news' })).toBeVisible();
  });
});

test('five sections fit on one line of the smallest phones', async ({ page }) => {
  for (const width of [320, 360, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    for (const path of ['/videos', '/news', '/news?team=miami-heat', home]) {
      await open(page, path);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${path} at ${width}`).toBeLessThanOrEqual(0);
    }
    const links = page.getByRole('navigation', { name: 'Main' }).getByRole('link');
    await expect(links).toHaveText(['Scores', 'Teams', 'Players', 'News', 'Videos']);
    const boxes = await Promise.all((await links.all()).map(async link => (await link.boundingBox())!));
    expect(new Set(boxes.map(({ y }) => y)).size).toBe(1);
    expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeLessThanOrEqual(width);
    expect(await links.first().evaluate(link => parseFloat(getComputedStyle(link).fontSize))).toBeGreaterThanOrEqual(14);
  }
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`videos and filtered news are readable in the ${colorScheme} theme`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await fakePlayer(page, PLAYS);
    for (const path of ['/news?team=miami-heat', '/news?team=utah-jazz', '/teams/los-angeles-lakers', '/videos']) {
      await open(page, path);
      expect(await lowContrastText(page), path).toEqual([]);
    }
    await videoButtons(page).first().click();
    await expect(page.getByRole('dialog').getByRole('status')).toHaveCount(0);
    expect(await lowContrastText(page)).toEqual([]);
  });
}
