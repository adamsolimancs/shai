import { checkPage, expect, open, test } from './app';

// Windows and many Macs show a scrollbar that takes space, which makes the page narrower than
// the window. Headless browsers hide it unless told otherwise.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('no page scrolls sideways beside a scrollbar', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Scrollbars on phones lie over the page.');
  // Too low for any of these pages, so that each has a scrollbar.
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.addInitScript(() => {
    addEventListener('DOMContentLoaded', () => document.head.insertAdjacentHTML('beforeend', '<style>::-webkit-scrollbar { width: 15px; height: 15px }</style>'));
  });
  for (const path of ['/?offseason=0', '/?offseason=1', '/scores', '/teams', '/ask']) {
    await open(page, path);
    if (path !== '/ask') expect(await page.evaluate(() => innerWidth - document.documentElement.clientWidth), path).toBe(15);
    await checkPage(page);
  }
});
