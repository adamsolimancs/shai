import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { encode } from 'next-auth/jwt';

import { easternTime, morning, setClock, today } from './fixtures.mjs';

type State = Record<string, string | number>;
type Recorded = { method: string; path: string; query: string; body: unknown; visitor: string | null; shared: string | null };
type Fixtures = {
  backendUrl: string;
  openaiUrl: string;
  backend: { set: (state: State) => Promise<void>; requests: () => Promise<Recorded[]> };
  // What time it is in New York, for the website and for the browser. Nine in the morning until set.
  clock: { set: (time: string, date?: string) => Promise<void> };
  // The stand-in for OpenAI's API. Its scenarios are listed in e2e/openai.mjs.
  openai: { set: (state: State) => Promise<void>; requests: () => Promise<{ question: string; model: string; messages: number; looked: boolean }[]> };
};

// The real Next server, router, server fetches and components run. Only the backend and
// outside images are replaced, and every test fails on an unexpected browser error.
export const test = base.extend<Fixtures>({
  backendUrl: ['http://127.0.0.1:18080', { option: true }],
  backend: async ({ request, backendUrl }, provide) => {
    await provide({
      set: async state => { await request.post(`${backendUrl}/__scenario`, { data: state }); },
      requests: async () => (await request.get(`${backendUrl}/__requests`)).json(),
    });
  },
  clock: async ({ page }, provide) => {
    await provide({
      set: async (time, date = today()) => {
        const moment = easternTime(date, time);
        setClock(moment);
        await page.clock.setFixedTime(moment);
      },
    });
    setClock(morning());
  },
  openaiUrl: ['http://127.0.0.1:18081', { option: true }],
  openai: async ({ request, openaiUrl }, provide) => {
    await provide({
      set: async state => { await request.post(`${openaiUrl}/__scenario`, { data: state }); },
      requests: async () => (await request.get(`${openaiUrl}/__requests`)).json(),
    });
  },
  page: async ({ page, request, backendUrl }, provide) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      // Pages that do not exist and failed searches answer with an error status on purpose.
      // The development server repeats what Auth.js logs about a session that ran out.
      // Every way a question can be turned away is an error status too.
      if (message.location().url.endsWith('/api/ask') && message.text().startsWith('Failed to load resource:')) return;
      if (message.type() === 'error' && !/Failed to load resource:.*(?:404|429|502)|\[auth\]\[(?:error|cause|details)\]/.test(message.text())) errors.push(message.text());
    });
    await page.route('**/*', async route => {
      const { hostname } = new URL(route.request().url());
      if (hostname === '127.0.0.1' || hostname === 'localhost') return route.continue();
      if (route.request().resourceType() !== 'image') return route.abort();
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>' });
    });
    await provide(page);
    expect(errors).toEqual([]);
    expect(await (await request.get(`${backendUrl}/__unknown`)).json()).toEqual([]);
  },
});
export { expect };

// Typing before React takes over a field loses the text, so wait until every control is live.
export async function open(page: Page, path: string) {
  const response = await page.goto(path);
  await page.waitForFunction(() => [...document.querySelectorAll('a, button, input:not([type=hidden]), textarea, select')]
    .every(element => Object.keys(element).some(key => key.startsWith('__reactFiber$'))));
  return response;
}

// Every page but home keeps its search box in a dialog behind the header's button. Without the
// assistant the button does not mention it.
export const searchButton = (page: Page) => page.getByRole('banner').getByRole('button', { name: /^(Ask AI or search|Search)$/ });
export async function openSearch(page: Page) {
  await searchButton(page).click();
  return searchBox(page);
}
export const searchBox = (page: Page) => page.getByRole('combobox', { name: 'Search or ask a question' });

// Google is outside these tests, so they start from the cookie a sign-in would have left.
const FAN = { sub: 'google:1', name: 'Fixture Fan', email: 'fixture@example.com', provider: 'google' };
export async function signIn(context: BrowserContext, baseURL: string, token: Record<string, unknown> = FAN, maxAge?: number) {
  const name = 'authjs.session-token';
  const value = await encode({ secret: 'fixture-only-auth-secret', salt: name, token, maxAge });
  await context.addCookies([{ name, value, url: baseURL, httpOnly: true, sameSite: 'Lax' }]);
}

// How far the page scrolls sideways. A scrollbar that takes space makes the page narrower than the window.
export const sidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// Things that are wrong on any page.
export async function checkPage(page: Page) {
  await expect(page).toHaveTitle(/ShAI/);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('main')).not.toContainText(/undefined|\bNaN\b|\bnull\b|\[object/);
  expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
  // The data's licence asks for this wherever the data is shown.
  const footer = page.getByRole('contentinfo');
  await expect(footer).toContainText('Data: SportsDataverse (sportsdataverse.org), CC BY 4.0, adapted by ShAI');
  await expect(footer.getByRole('link', { name: 'SportsDataverse' })).toHaveAttribute('href', 'https://github.com/sportsdataverse/sportsdataverse-data');
  await expect(footer.getByRole('link', { name: 'CC BY 4.0' })).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/4.0/');
  // The NBA's terms ask for this one.
  await expect(footer).toContainText('Player details, awards and seasons before 1996–97: NBA.com');
}

export const WAKING = /The stats service sleeps when nobody is using it/;
