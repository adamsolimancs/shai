import { expect, test as base, type Page } from '@playwright/test';

type State = Record<string, string | number>;
type Recorded = { path: string; query: string; visitor: string | null; shared: string | null };
type Fixtures = {
  backendUrl: string;
  backend: { set: (state: State) => Promise<void>; requests: () => Promise<Recorded[]> };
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
  page: async ({ page, request, backendUrl }, provide) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      // Pages that do not exist and failed searches answer with an error status on purpose.
      if (message.type() === 'error' && !/Failed to load resource:.*(?:404|429|502)/.test(message.text())) errors.push(message.text());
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
  await page.waitForFunction(() => [...document.querySelectorAll('a, button, input:not([type=hidden]), select')]
    .every(element => Object.keys(element).some(key => key.startsWith('__reactFiber$'))));
  return response;
}

// Things that are wrong on any page.
export async function checkPage(page: Page) {
  await expect(page).toHaveTitle(/ShAI/);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('main')).not.toContainText(/undefined|\bNaN\b|\bnull\b|\[object/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

export const WAKING = /The stats service sleeps when nobody is using it/;
