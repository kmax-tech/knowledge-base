import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 0,  // no time limit for tests
    hookTimeout: 0,  // no time limit for beforeEach/afterEach
  },
});