import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  // The tests share one agent.
  workers: 1,
  outputDir: '../test-results',
  timeout: process.env.SHOTS ? 180_000 : 120_000,
  use: { baseURL: 'http://localhost:4100', trace: 'retain-on-failure' },
  webServer: { command: 'node e2e/start.mjs', cwd: '..', url: 'http://localhost:4100/api/health', reuseExistingServer: false, gracefulShutdown: { signal: 'SIGTERM', timeout: 9000 } },
});
