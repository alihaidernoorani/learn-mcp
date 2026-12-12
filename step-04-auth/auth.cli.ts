import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/auth-options";

// Only for Better Auth's CLI. `npx auth generate` loads this file in Node to
// see which plugins we use, and so which tables D1 needs. D1 is SQLite, so an
// empty in-memory SQLite database stands in for it here, and the CLI writes
// every table it needs as SQL. The other values are placeholders: the real
// Worker reads them from its env (src/auth.ts).
export const auth = betterAuth({
  ...authOptions({ baseURL: "http://localhost:5173", secret: "cli-only-placeholder-not-a-real-secret" }),
  database: new DatabaseSync(":memory:"),
});
