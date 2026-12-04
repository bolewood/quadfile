import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    // tools/trends is the PRD 041 trend builder: it imports this app's lib
    // code, so its tests run here, in CI, with the same resolver.
    include: ["src/**/*.test.ts", "src/**/*.test.tsx", "../tools/trends/**/*.test.ts"],
    unstubEnvs: true,
    setupFiles: ["./vitest.setup.ts"],
  },
});
