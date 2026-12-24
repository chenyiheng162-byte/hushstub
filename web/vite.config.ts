import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export default defineConfig({
  base: "./",
  define: { global: "globalThis", "process.env.NODE_DEBUG": "false" },
  resolve: { alias: { assert: path("./src/shims/assert.ts"), events: path("../node_modules/events/events.js") } },
  build: { target: "es2022", chunkSizeWarningLimit: 5000 },
});
