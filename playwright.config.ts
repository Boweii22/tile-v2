import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5174',
    // The full Chromium build; works without the separate headless shell.
    channel: 'chromium',
  },
  webServer: [
    {
      command: 'node apps/relay/src/main.ts',
      url: 'http://localhost:8788/healthz',
      env: { PORT: '8788' },
      reuseExistingServer: false,
    },
    {
      command: 'pnpm --filter @tile/web exec vite --port 5174 --strictPort --bypass-lock',
      url: 'http://localhost:5174/sim.html',
      env: { RELAY_PORT: '8788' },
      reuseExistingServer: false,
    },
  ],
});
