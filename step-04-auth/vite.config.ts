import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Builds and runs the Worker with Cloudflare's Vite plugin. `cf dev`,
// `cf build` and `cf deploy` use this file; the Worker settings themselves
// (name, date, bindings) live in cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflare()],
});
