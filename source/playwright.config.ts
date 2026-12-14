import { defineConfig } from '@playwright/test';

// 90 s (was 45): since 0.80 every new account passes the welcome tour and its recovery key first, and the PC app
// tests run eight copies of Orbit at once.
export default defineConfig({ testDir: './tests', timeout: 90_000, retries: 0, reporter: 'line' });
