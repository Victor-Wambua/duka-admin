import { defineConfig } from '@playwright/test';

const PORT = 4228;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    launchOptions: process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {},
  },
  webServer: {
    // Build, load a fresh demo database, and serve the single deployable server.
    command: 'npm run build && npm run seed -- --reset && npm start',
    env: { PORT: String(PORT), DB_PATH: './data/e2e.db', DEMO_MODE: 'true' },
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
