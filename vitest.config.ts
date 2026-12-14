import { defineConfig } from 'vitest/config';

// Backend and bridge tests. The dashboard has its own jsdom config.
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'] },
});
