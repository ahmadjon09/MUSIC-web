import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/** Unit tests run in plain Node; the `@/` alias mirrors tsconfig's paths. */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
