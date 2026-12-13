import { defineConfig, devices } from '@playwright/test'

// E2E_PORT runs the suite against its own dev server, e.g. from a second
// checkout while another dev server holds the default port
const PORT = Number(process.env.E2E_PORT ?? 3000)
const preview = process.env.E2E_PREVIEW === '1'
const BASE_URL = `http://localhost:${PORT}`

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'line',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  webServer: {
    command: `npm run ${preview ? 'preview' : 'dev'} -- --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !preview && !process.env.CI,
  },
})
