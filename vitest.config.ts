import { defaultExclude, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...defaultExclude, "**/.worktrees/**"],
    allowOnly: false,
    passWithNoTests: false,
    reporters: [
      "default",
      {
        onTestCaseResult(test) {
          if (
            test.result().state !== "passed" ||
            test.diagnostic()?.flaky === true ||
            test.options.fails === true
          ) {
            process.exitCode = 1;
          }
        },
      },
    ],
  },
});
