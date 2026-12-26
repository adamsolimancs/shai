import type { Page } from '@playwright/test';

import { checkPage, expect, open, openSearch, searchBox, test } from './app';
import { lowContrastText } from './contrast';

// The whole way from the search box to an answer. The route, the lookups and the link filter
// are the site's own. Only OpenAI is played by a stand-in (e2e/openai.mjs).

const LEADER = 'Who leads the league in scoring?';
const asking = (question: string) => `/ask?q=${encodeURIComponent(question)}`;
const box = (page: Page) => page.getByRole('textbox', { name: /^Ask a / });
const done = (page: Page) => expect(page.getByRole('button', { name: 'Copy answer' }).last()).toBeVisible();
const answer = (page: Page) => page.locator('[data-answer]').last();
const problem = (page: Page, text: string | RegExp) => page.locator('#content p:not([role])').filter({ hasText: text });

test.beforeEach(async ({ backend, openai }) => {
  await backend.set({});
  await openai.set({});
});

test('another site cannot ask for a visitor, with a link or a hidden frame', async ({ page, openai, baseURL }) => {
  const address = `${baseURL}${asking(LEADER)}`;
  await page.route('http://evil.example/', route => route.fulfill({
    contentType: 'text/html',
    body: `<iframe src="${address}" onload="document.title = 'loaded'"></iframe><a href="${address}">Win a prize</a>`,
  }));
  await page.goto('http://evil.example/');
  await expect(page).toHaveTitle('loaded');
  await page.getByRole('link', { name: 'Win a prize' }).click();
  await expect(box(page)).toHaveValue(LEADER);
  await expect(page.getByRole('heading', { level: 1, name: 'Ask a question about basketball' })).toBeVisible();
  // Asking happens on a timer, so give it time to go wrong.
  await page.waitForTimeout(1_000);
  expect(await openai.requests()).toEqual([]);
  await box(page).press('Enter');
  await done(page);
  // A refresh finds that chat again.
  const asked = (await openai.requests()).length;
  await page.reload();
  await done(page);
  expect(await openai.requests()).toHaveLength(asked);
});

test.describe('from the search box', () => {
  test('a name is completed while typing, and Enter opens its page', async ({ page, openai }) => {
    await open(page, '/?offseason=0');
    const input = searchBox(page);
    await input.pressSequentially('lebr');
    const rest = page.locator('[data-completion]');
    await expect(rest).toContainText('on James');
    // The offered part starts exactly where the typed part ends.
    const gap = await rest.evaluate(element => {
      const [typed, offered] = [...element.children].map(child => child.getBoundingClientRect());
      const field = element.previousElementSibling as HTMLInputElement;
      const style = getComputedStyle(field);
      const pen = document.createElement('canvas').getContext('2d')!;
      pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      pen.letterSpacing = style.letterSpacing;
      const end = field.getBoundingClientRect().left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth) + pen.measureText(field.value).width;
      return Math.max(Math.abs(offered.left - end), Math.abs(offered.left - typed.right));
    });
    expect(gap).toBeLessThan(1);
    await input.press('Backspace');
    await expect(input).toHaveValue('leb');
    await expect(rest).toContainText('ron James');
    await input.press('Tab');
    await expect(input).toHaveValue(/^lebron james$/i);
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(page).toHaveURL(/\/players\/2544$/);
    expect(await openai.requests()).toEqual([]);
  });

  test('a question opens the chat and is answered with cards', async ({ page }) => {
    await open(page, '/?offseason=0');
    await searchBox(page).fill('What happened in the Lakers game last night?');
    await expect(page.getByRole('option').first()).toHaveAccessibleName(/^Ask ShAI: What happened/);
    await searchBox(page).press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'What happened in the Lakers game last night?' })).toBeVisible();
    await done(page);
    await expect(answer(page)).toHaveText('The Los Angeles Lakers beat the Celtics 110-102 last night. ESPN has a story about it, and there are full highlights.');
    await expect(answer(page).getByRole('link', { name: 'a story about it' })).toHaveAttribute('target', '_blank');
    const cards = page.getByRole('complementary', { name: 'In this answer' });
    await expect(cards.getByRole('link', { name: 'Los Angeles Lakers', exact: true })).toHaveAttribute('href', '/teams/los-angeles-lakers');
    await expect(cards.getByRole('link', { name: /Celtics 102, Lakers 110, Final/ })).toHaveAttribute('href', /^\/boxscore\/\d{10}$/);
    await expect(cards.getByRole('link', { name: /Fixture story/ })).toBeVisible();
    // Nothing lies over anything else.
    const boxes = await cards.locator(':scope > *').evaluateAll(parts => parts.map(part => ({ top: part.getBoundingClientRect().top, bottom: Math.max(...[part, ...part.querySelectorAll('*')].filter(e => !e.closest('.sr-only')).map(e => e.getBoundingClientRect().bottom)) })));
    for (const [index, { top }] of boxes.entries()) if (index) expect(top).toBeGreaterThanOrEqual(boxes[index - 1].bottom);
    await checkPage(page);
    await answer(page).getByRole('link', { name: 'Los Angeles Lakers' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Los Angeles Lakers' })).toBeVisible();
  });

  test('the dialog on another page does the same, and so does an example', async ({ page }) => {
    await open(page, '/teams');
    const input = await openSearch(page);
    await input.fill(LEADER);
    await input.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: LEADER })).toBeVisible();
    await expect(input).toBeHidden();
    await done(page);
    // From the chat itself, a new question in the header is a new chat.
    await openSearch(page);
    await input.fill('Compare LeBron and Luka');
    await input.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Compare LeBron and Luka' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: LEADER })).toHaveCount(0);
    await done(page);
    await page.getByRole('main').getByRole('link', { name: 'New chat' }).click();
    await page.getByRole('link', { name: 'Who won the last five MVP awards?' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Who won the last five MVP awards?' })).toBeVisible();
    await done(page);
  });
});

test.describe('a chat', () => {
  test('is asked once: not again by a refresh, the back button or strict mode', async ({ page, openai }) => {
    await open(page, asking(LEADER));
    await done(page);
    // One call looks the leaders up, the other writes the answer.
    const once = [expect.objectContaining({ looked: false }), expect.objectContaining({ looked: true })];
    expect(await openai.requests()).toEqual(once);
    await page.reload();
    await done(page);
    await expect(answer(page)).toContainText('leads the league with 30.4 points');
    await answer(page).getByRole('link', { name: 'LeBron James' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'LeBron James' })).toBeVisible();
    await page.goBack();
    await done(page);
    expect(await openai.requests()).toEqual(once);
  });

  test('keeps what was said before for a follow-up, and starts over with a new chat', async ({ page, openai }) => {
    await open(page, asking(LEADER));
    await done(page);
    if (test.info().project.name === 'desktop') await expect(box(page)).toBeFocused();
    await box(page).fill('And in rebounds?');
    await box(page).press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: 'And in rebounds?' })).toBeVisible();
    await expect(answer(page)).toHaveText('He is also first in rebounds, with 13.1 per game.');
    await done(page);
    expect((await openai.requests()).at(-1)).toMatchObject({ question: expect.stringContaining('And in rebounds?'), messages: 3 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await page.getByRole('main').getByRole('link', { name: 'New chat' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ask a question about basketball' })).toBeVisible();
    await expect(page).toHaveURL(/\/ask$/);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 2, name: 'And in rebounds?' })).toBeVisible();
  });

  test('a hard question goes to the stronger model, and an easy one does not', async ({ page, openai }) => {
    await page.goto('/ask?q=' + encodeURIComponent('Here is a hard one'));
    await expect(page.getByRole('paragraph').filter({ hasText: 'That took some digging.' })).toBeVisible();
    expect((await openai.requests()).map(({ model }) => model)).toEqual(['gpt-6.1-terra', 'gpt-6.2-sol']);
    await openai.set({});
    await page.goto('/ask?q=' + encodeURIComponent('Who leads the league in scoring?'));
    await expect(page.getByRole('paragraph').filter({ hasText: /leads the league with 30\.4/ })).toBeVisible();
    expect(new Set((await openai.requests()).map(({ model }) => model))).toEqual(new Set(['gpt-6.1-terra']));
  });

  test('says what it is doing, and stops when told to', async ({ page, openai }) => {
    await openai.set({ hold: 'lookup' });
    await open(page, asking(LEADER));
    await expect(page.getByRole('status')).toHaveText('Putting the answer together');
    await openai.set({ hold: 'answer' });
    await page.getByRole('main').getByRole('link', { name: 'New chat' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ask a question about basketball' })).toBeVisible();
    await box(page).fill(LEADER);
    await box(page).press('Enter');
    await expect(answer(page)).toContainText('leads the league');
    await box(page).fill('Typed while waiting');
    await box(page).press('Escape');
    await box(page).press('Enter');
    await expect(box(page)).toHaveValue('Typed while waiting');
    await page.getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByText('You stopped this answer.')).toBeVisible();
    // Stop only stops. It must not send what is waiting in the box.
    await expect(box(page)).toHaveValue('Typed while waiting');
    await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0);
    await openai.set({});
    await expect(answer(page)).not.toContainText('a third of the season');
    await expect(page.getByRole('button', { name: 'Ask', exact: true })).toBeEnabled();
  });

  test('follows a long answer, until the reader scrolls up', async ({ page, openai }) => {
    await openai.set({ pace: 12 });
    await open(page, asking('Explain the pick and roll at length'));
    const gap = () => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
    await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 15_000 }).toBeGreaterThan(200);
    // The box stays in reach the whole time.
    await expect(box(page)).toBeInViewport({ ratio: 1 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const grown = await gap();
    await expect.poll(gap).toBeGreaterThan(grown + 100);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(box(page)).toBeInViewport({ ratio: 1 });
    await openai.set({});
  });

  test('draws a table that scrolls inside itself', async ({ page }) => {
    await open(page, asking('Compare LeBron James and Luka Dončić'));
    await done(page);
    await expect(answer(page).getByRole('columnheader')).toHaveText(['Player', 'Team', 'Points', 'Rebounds', 'Assists']);
    await expect(answer(page).getByRole('row', { name: /Luka/ })).toContainText('30.3');
    await checkPage(page);
  });

  test('never links or loads what the site did not vouch for', async ({ page }) => {
    const outside: string[] = [];
    page.on('request', request => { if (request.url().includes('evil.example')) outside.push(request.url()); });
    await open(page, asking('Say something hostile'));
    await done(page);
    expect(await answer(page).getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual(['/players/2544']);
    await expect(answer(page).locator('img, script, iframe')).toHaveCount(0);
    await expect(answer(page)).toContainText('is safe.');
    expect(outside).toEqual([]);
  });
});

test.describe('when a question cannot be answered', () => {
  for (const [name, fixture, state, message, retry, pages] of [
    ['asked too fast', 'backend', { assistant: 'too fast' }, 'You are asking questions quickly.', true, false],
    ['no questions left today', 'backend', { assistant: 'no more today' }, 'You have asked all your questions for today.', false, true],
    ['the site has used up its questions', 'backend', { assistant: 'site used up' }, 'The assistant has answered all it can today.', false, true],
    ['OpenAI is busy', 'openai', { fail: 'busy' }, /busy/, true, false],
    ['OpenAI is broken', 'openai', { fail: 'broken' }, /not available right now/, true, false],
    ['the question is refused', 'openai', { fail: 'refused' }, /.+/, false, false],
  ] as const) {
    test(name, async ({ page, backend, openai }) => {
      await (fixture === 'backend' ? backend : openai).set(state);
      await open(page, asking(LEADER));
      await expect(problem(page, message).first()).toBeVisible({ timeout: 15_000 });
      const again = page.getByRole('button', { name: 'Try again' });
      await expect(again).toHaveCount(retry ? 1 : 0);
      await expect(page.getByRole('main').getByRole('link', { name: 'Scores', exact: true })).toHaveCount(pages ? 1 : 0);
      await expect(page.locator('[data-answer]')).toHaveCount(0);
      await checkPage(page);
      if (!retry) return;
      await backend.set({});
      await openai.set({});
      // Turned off for as long as the server asked for.
      await expect(again).toBeEnabled({ timeout: 40_000 });
      await again.click();
      await done(page);
      await expect(answer(page)).toContainText('leads the league');
    });
  }

  test('an answer that breaks off keeps its text and can be asked again', async ({ page, openai }) => {
    await openai.set({ hold: 'answer' });
    await open(page, asking(LEADER));
    await expect(answer(page)).toContainText('leads the league');
    // Leaving in the middle: what was there is kept, and nothing is asked by itself.
    await page.reload();
    await expect(problem(page, 'This answer was cut off before it was finished.')).toBeVisible();
    await expect(answer(page)).toContainText('leads the league');
    await openai.set({});
    expect(await openai.requests()).toEqual([]);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(answer(page)).toContainText('a third of the season');
    await done(page);
  });
});

test('the chat is kept out of search engines, and is not asked by the server', async ({ request, openai }) => {
  const response = await request.get(asking(LEADER));
  expect(await response.text()).toMatch(/<meta name="robots" content="noindex/);
  expect(await openai.requests()).toEqual([]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every text on the chat can be read in ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await open(page, '/ask');
    expect(await lowContrastText(page)).toEqual([]);
    await open(page, asking('Compare LeBron James and Luka Dončić'));
    await done(page);
    expect(await lowContrastText(page)).toEqual([]);
  });
}
