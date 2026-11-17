import { defineConfig, devices } from "@playwright/test";
const origin = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000";
const demoKey = process.env.DEMO_ADMIN_KEY ?? "codex-local-e2e-only-secret-48-characters";
export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 45_000,
  use: {
    baseURL: origin,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `npm run dev -- --host 127.0.0.1 --port ${new URL(origin).port} --strictPort`,
        env: { NODE_ENV: "development", GATHERLANE_TEST_MODE: "true", DEMO_ADMIN_KEY: demoKey },
        url: origin + "/api/health",
        timeout: 90_000,
        reuseExistingServer: false,
      },
});
