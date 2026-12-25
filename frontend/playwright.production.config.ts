import { defineConfig } from '@playwright/test';

// Caching only exists in a production build, so this checks the real one. The build runs
// first and the fixture backend starts after it: a build must not need the backend.
const PORT = 3102;
const FIXTURE_PORT = '18082';
export default defineConfig<{ backendUrl: string }>({
  testDir: './e2e',
  testMatch: ['cold-start.spec.ts', 'production.spec.ts'],
  fullyParallel: false,
  workers: 1,
  outputDir: '/tmp/shai-e2e-production',
  reporter: 'list',
  use: { browserName: 'chromium', viewport: { width: 1440, height: 1000 }, baseURL: `http://127.0.0.1:${PORT}`, backendUrl: `http://127.0.0.1:${FIXTURE_PORT}`, trace: 'retain-on-failure' },
  webServer: [
    {
      // A build keeps the last one's cached data, and this story starts with none.
      command: `rm -rf .next-e2e-production && npm run build && npm run start -- --hostname 127.0.0.1 --port ${PORT}`,
      url: `http://127.0.0.1:${PORT}/signin`, reuseExistingServer: false, timeout: 300_000,
      env: {
        NEXT_DIST_DIR: '.next-e2e-production', BACKEND_API_BASE_URL: `http://127.0.0.1:${FIXTURE_PORT}`, BACKEND_API_KEY: 'fixture-key',
        AUTH_SECRET: 'fixture-only-auth-secret', AUTH_TRUST_HOST: 'true', REVALIDATE_SECRET: 'fixture-revalidate-secret',
        // Without these nothing can reach Google, even with real keys in .env.local.
        GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '',
        // Production starts without a Claude key, so this is also where the site is tested without one.
        ANTHROPIC_API_KEY: '',
        HOOPR_POC_ENABLED: 'false', VERCEL: '', TRUSTED_CLIENT_IP_HEADER: 'x-fixture-client-ip',
      },
    },
    { command: 'node e2e/backend.mjs', url: `http://127.0.0.1:${FIXTURE_PORT}/health`, reuseExistingServer: false, env: { FIXTURE_PORT } },
  ],
});
