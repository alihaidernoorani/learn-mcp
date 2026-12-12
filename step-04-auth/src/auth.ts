import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";

// The value in .dev.vars.example. It is public (it's committed), so a Worker
// that runs with it has no real secret at all.
const EXAMPLE_SECRET = "replace-with-a-long-random-value";

// Stops the Worker with a clear message when BETTER_AUTH_SECRET was never set
// or is still the example value, instead of signing cookies and the OAuth
// flow with a value anyone could read. (Better Auth itself only warns when the
// secret is shorter than 32 characters, and the example value is exactly 32.)
function requireSecret(secret: string | undefined): string {
  if (!secret || secret === EXAMPLE_SECRET) {
    throw new Error(
      "BETTER_AUTH_SECRET is not set (or is still the example value). Make one with `npx auth secret`: put it in .dev.vars for local runs, and set it as a Worker secret before deploying.",
    );
  }
  return secret;
}

// The one Better Auth instance for this Worker, built once when the Worker
// starts. It holds settings only, never a request's data: every request
// brings its own cookie or token, and the data lives in D1.
export const auth = betterAuth(
  authOptions({
    baseURL: env.BETTER_AUTH_URL,
    secret: requireSecret(env.BETTER_AUTH_SECRET),
    database: env.AUTH_DB,
  }),
);
