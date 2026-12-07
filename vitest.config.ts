import { defineConfig } from 'vitest/config';

// Restrict discovery to source tests. Without this, Vitest also picks up the
// compiled copies of test files that `tsc --build` emits under dist/.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
});
