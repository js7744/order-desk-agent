import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { host: "127.0.0.1", port: 5180, strictPort: true, proxy: { "/api": "http://127.0.0.1:3100" } },
  test: { root: ".", include: ["test/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
});
