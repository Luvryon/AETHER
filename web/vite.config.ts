import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const core = fileURLToPath(new URL("../src/core", import.meta.url));

// `base: "./"` makes the build work from any sub-path (GitHub Pages project sites) together with the hash router.
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: { alias: { "@core": core } },
  server: { fs: { allow: [".."] } },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 700 },
  test: { environment: "jsdom", globals: true, include: ["src/**/*.test.{ts,tsx}"], setupFiles: ["./src/test-setup.ts"] },
});
