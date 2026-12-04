import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // tools/trends (PRD 041 trend builder) and tools/insights (PRD 041
    // insight worker) import this app's lib code, so their tests run here, in
    // CI, with the same resolver. tools/insights/spike/ keeps its own
    // node:test suite and is not matched (no recursion).
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "../tools/trends/**/*.test.ts", "../tools/insights/*.test.ts"],
    unstubEnvs: true,
    setupFiles: ["./vitest.setup.ts"],
  },
});
