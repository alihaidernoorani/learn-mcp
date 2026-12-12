import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { authOptions } from "./auth-options";

// The one Better Auth instance for this Worker, built once when the Worker
// starts. It holds settings only, never a request's data: every request
// brings its own cookie or token, and the data lives in D1.
export const auth = betterAuth(
  authOptions({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
  }),
);
