import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), reading the same
// cloudflare.config.ts as `cf dev` and `cf deploy`.
export default defineConfig({
  plugins: [cloudflareTest({ config: true })],
});
