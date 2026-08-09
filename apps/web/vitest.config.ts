import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Mirror the tsconfig `@/*` path alias. Route handlers import their own
    // dependencies as `@/lib/...`, so without this no API route is importable
    // from a test at all — which is why the route layer had no coverage.
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // Build-time-only Next guard with no runtime behaviour; without this stub
      // every `import "server-only"` module is untestable.
      "server-only": fileURLToPath(
        new URL("./tests/stubs/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    globals: true,
    setupFiles: ["tests/setup-ui.ts"],
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
  },
});
