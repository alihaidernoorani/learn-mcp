import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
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
		},
	},
});
