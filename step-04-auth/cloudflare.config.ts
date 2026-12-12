import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's public address once deployed.
const DEPLOYED_URL = "https://learn-mcp-step-04.alihaider-mcp.workers.dev";
// The address of `npm run dev` (cf dev, through Vite) on your own computer.
const LOCAL_URL = "http://localhost:5173";

// A function, so the config can tell local runs (`cf dev` runs in mode
// "development", the tests in mode "test") from a deploy (mode "production").
export default defineConfig(({ mode }) => ({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-12",
		entrypoint,
		observability: {
			enabled: true,
		},
		env: {
			NOTES: bindings.kv({
				id: "4419d8752d134cbdaa1fcbf8c5be1412",
			}),
			// Sign-in data only (users, sessions, companies, registered apps).
			// The notes stay in KV.
			AUTH_DB: bindings.d1({
				id: "dbd696f8-cb52-48d5-a377-726ae20a717c",
				name: "learn-mcp-step-04-auth",
			}),
			// Where the Worker lives. Better Auth builds its URLs, the token
			// issuer and the token audience (<this>/mcp) from it.
			BETTER_AUTH_URL: bindings.text(mode === "development" || mode === "test" ? LOCAL_URL : DEPLOYED_URL),
			// Signs cookies and the OAuth flow. Locally it comes from .dev.vars;
			// for the deployed Worker you set it once with
			// `npx cf workers secrets update BETTER_AUTH_SECRET`. Never committed.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
}));
