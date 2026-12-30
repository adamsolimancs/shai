import type { Page } from '@playwright/test';

import { checkPage, expect, open, test } from './app';
import { addDays, schedule, today } from './fixtures.mjs';

// What is on depends on the time, and what it is called on where the visitor is. Last night's
// games were BOS at LAL and NYK at MIA. LAL at DEN is on at 7:30 this evening in New York.
const home = '/?offseason=0';
const headings = (page: Page) => page.getByRole('main').getByRole('heading', { level: 2 });
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
// The day the strip of days marks as today.
const markedDay = (page: Page) => page.getByRole('navigation', { name: 'Choose a day' }).getByRole('link', { name: /, today/ });
const pageOf = (date: string) => `/scores?date=${date}`;

test.beforeEach(async ({ backend }) => backend.set({}));

test('ten past midnight still belongs to the night before', async ({ page, clock }) => {
  await clock.set('00:10');
  for (const path of [home, '/scores']) {
    await open(page, path);
    await expect(headings(page).nth(0)).toHaveText(/^Tonight’s scores/);
    await expect(headings(page).nth(1)).toHaveText(/^Today’s games/);
    await expect(page.getByRole('link', { name: /Celtics 102, Lakers 110/ })).toBeVisible();
    await checkPage(page);
  }
  await expect(markedDay(page)).toHaveAttribute('href', pageOf(today()));
});

test('last night’s games stay on the page when the next ones take over before their scores are in', async ({ page, backend, clock }) => {
  await backend.set({ games: 'early game', scores: 'late' });
  // The game at one takes over at seven.
  await clock.set('07:05');
  await open(page, home);
  await expect(headings(page).nth(0)).toHaveText('Today’s games');
  await expect(headings(page).nth(1)).toHaveText('Last night’s games');
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: 'Awaiting score' })).toHaveCount(2);
  await checkPage(page);
  await open(page, '/scores');
  await expect(headings(page)).toHaveText([/^Today’s games/, /^Tomorrow’s games/, /^Last night’s games/]);
});

test('games without a score are not called scores', async ({ page, backend, clock }) => {
  await backend.set({ scores: 'late' });
  // Nothing has come in for two nights.
  await clock.set('09:00', addDays(today(), 1));
  await open(page, home);
  await expect(headings(page).nth(0)).toHaveText('Last night’s games');
  await expect(headings(page).nth(1)).toHaveText('Earlier games');
  await open(page, '/scores');
  await expect(headings(page)).toHaveText([/^Last night’s games/, /^Tonight’s games/, /^Earlier games/]);
});

test('a team’s game does not vanish between its tip-off and its score', async ({ page, clock }) => {
  await clock.set('20:00');
  await open(page, '/teams/los-angeles-lakers');
  await expect(region(page, 'Latest results').getByRole('listitem')).toHaveText([/at\s*Nuggets\s*Awaiting score/, /vs\s*Celtics\s*W\s*110-102/]);
  await expect(page.getByRole('heading', { name: 'Next games' })).toHaveCount(0);
  await checkPage(page);

  await open(page, home);
  await page.getByLabel('Follow a team').selectOption({ label: 'Los Angeles Lakers' });
  await expect(region(page, 'Your team')).toContainText(/Awaiting score\s*at Nuggets/);
  await checkPage(page);
});

test('a box score from before the end of its game says when to come back', async ({ page, backend, clock }) => {
  await backend.set({ boxscore: 'before the game' });
  await clock.set('20:00');
  await open(page, `/boxscore/${schedule().find(game => game.date === today())!.game_id}`);
  await expect(page.getByText('Awaiting score')).toBeVisible();
  await expect(page.getByText('The box score will be here the morning after the game.')).toBeVisible();
  await checkPage(page);
});

test.describe('in Los Angeles', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('it is still the day before', async ({ page, clock }) => {
    // Ten past nine in the evening there.
    await clock.set('00:10');
    await open(page, home);
    // They began at 4:30 there, or at 5:30 in summer.
    await expect(headings(page).nth(0)).toHaveText(/^(Today|Tonight)’s scores/);
    await expect(headings(page).nth(1)).toHaveText('Tomorrow’s games');
    await open(page, '/scores');
    await expect(headings(page).nth(0)).toHaveText(/^(Today|Tonight)’s scores/);
    await expect(markedDay(page)).toHaveAttribute('href', pageOf(addDays(today(), -1)));
    await expect(page.getByRole('link', { name: 'Previous day' })).toHaveAttribute('href', pageOf(addDays(today(), -2)));
    await expect(page.getByLabel('Go to a date')).toHaveValue(addDays(today(), -1));
    await checkPage(page);
  });

  test('the times are the visitor’s own', async ({ page }) => {
    await open(page, home);
    await expect(region(page, 'Tonight’s games').or(region(page, 'Today’s games')).getByRole('listitem')).toContainText(/4:30 PM PST|4:30 PM PDT|5:30 PM PDT/);
  });
});
