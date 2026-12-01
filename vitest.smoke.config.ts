import { defineConfig } from "vitest/config";

// Integration smoke tests that need a live local DB. Kept out of `npm test`
// (default include only matches *.test.ts) so the unit suite stays DB-free.
export default defineConfig({
  test: {
    include: ["src/tests/**/*.smoke.ts"],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
