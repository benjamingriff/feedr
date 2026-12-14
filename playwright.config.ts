import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './apps/api/test/web.ts',
  outputDir: 'dist/test-results',
  use: {
    timezoneId: 'UTC',
    viewport: { width: 390, height: 844 },
    screenshot: 'only-on-failure',
  },
});
