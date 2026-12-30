import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { defineConfig } from '@playwright/test';

import { morning, setClock, today } from './e2e/fixtures.mjs';

// Set once, by the process that starts the servers and the tests. They all inherit it.
if (!process.env.FIXTURE_CLOCK) {
  process.env.FIXTURE_DATE = today();
  process.env.FIXTURE_CLOCK = join(tmpdir(), `shai-e2e-clock-${process.pid}`);
  setClock(morning());
}

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['cold-start.spec.ts', 'production.spec.ts'], // Need a production build: playwright.production.config.ts.
  fullyParallel: false,
  workers: 1, // One fixture backend; each test resets its scenario.
  retries: 0,
  outputDir: '/tmp/shai-e2e',
  reporter: 'list',
  use: { extraHTTPHeaders: { 'Cache-Control': 'no-cache' }, baseURL: 'http://127.0.0.1:3100', timezoneId: 'America/New_York', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 1000 } } },
    { name: 'mobile', use: { browserName: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
  webServer: [
    { command: 'node e2e/backend.mjs', url: 'http://127.0.0.1:18080/health', reuseExistingServer: false },
    { command: 'node e2e/openai.mjs', url: 'http://127.0.0.1:18081/health', reuseExistingServer: false },
    {
      command: 'npm run dev -- --hostname 127.0.0.1 --port 3100',
      url: 'http://127.0.0.1:3100/scores', reuseExistingServer: false, timeout: 120_000,
      env: { NODE_OPTIONS: '--import=./e2e/clock.mjs', HOOPR_POC_ENABLED: 'true', NEXT_DIST_DIR: '.next-e2e', BACKEND_API_BASE_URL: 'http://127.0.0.1:18080', BACKEND_API_KEY: 'fixture-key', STATS_DEV_CACHE_SECONDS: '0', AUTH_SECRET: 'fixture-only-auth-secret', AUTH_TRUST_HOST: 'true', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', OPENAI_API_KEY: 'fixture-openai-key', OPENAI_BASE_URL: 'http://127.0.0.1:18081/v1', ASSISTANT_MODEL: '', ASSISTANT_HARD_MODEL: '', VERCEL: '', TRUSTED_CLIENT_IP_HEADER: 'x-fixture-client-ip' },
    },
  ],
});
