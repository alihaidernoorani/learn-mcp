import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), reading the same
// cloudflare.config.ts as `cf dev` and `cf deploy`.
//
// Each test run gets a fresh, empty local D1 database, so we read the SQL
// files in migrations/ here (in Node) and hand them to the tests as a
// binding; test/setup.ts applies them before any test runs.
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
    }),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
