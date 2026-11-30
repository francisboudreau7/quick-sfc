import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // the random-rung stress tests take ~2 s; under coverage instrumentation they can pass 5 s
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts", "app/**/*.ts"],
      reporter: ["text-summary", "html"],
      reportsDirectory: "coverage",
    },
  },
});
