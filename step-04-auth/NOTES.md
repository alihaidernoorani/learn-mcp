Live MCP URL: https://learn-mcp-step-04.alihaider-mcp.workers.dev/mcp

# Step 04 notes: Sign-in, companies and per-user notes

The step 3 notes server now needs a sign-in. Only signed-in users can use `/mcp`, and every tool call knows who is calling and for which company.

## What's in this step

- **Sign-in server:** Better Auth 1.7.30, inside the same Worker, with its data (users, sessions, companies, apps, tokens) in a D1 database, `learn-mcp-step-04-auth`. People sign in with an email and a password on our own `/sign-in` page, then approve the app on `/consent`.
- **OAuth for MCP:** the `mcp()` plugin is the OAuth 2.1 server, `jwt()` signs the access tokens, and `cimd()` reads an app's Client ID Metadata Document. Claude and ChatGPT both identify themselves that way (ChatGPT's is `https://chatgpt.com/oauth/client.json`). Dynamic Client Registration stays on as a fallback for older clients.
- **Companies and roles:** the `organization()` plugin. On a person's first sign-in they get their own company, as its `admin`. The token carries that company as `org_id`.
- **Protected `/mcp`:** with no token, or a bad one, `/mcp` answers 401 with a `WWW-Authenticate` header that points to `/.well-known/oauth-protected-resource/mcp`, which is how the apps find the sign-in server. A valid token must be signed by us, issued by us, made for this exact `/mcp` (audience), and not expired.
- **Role read on every call:** the token says who and which company, but the role comes from D1's `member` table on each request. A demotion counts at once, and someone removed from the company gets a 403 even with a valid token.
- **Per-user notes:** every KV key starts with `org:<orgId>:user:<userId>:note:`, built from the verified token, never from a tool argument. Another user can't read, list or delete my notes, even with the right note id, and that holds even inside the same company.
- **New tools:** `who_am_i` (shows the user, company and role) and `list_company_members` (admins only; a member gets a clear "Forbidden (403)" error).
- **Cloudflare CLI:** the step moved from Wrangler to `cf` 1.1 and Vite (`cloudflare.config.ts`, `vite.config.ts`).

## How signing in from Claude or ChatGPT works

1. The app calls `/mcp` without a token and gets a 401 that points to our discovery documents.
2. It reads them and sends me to our `/sign-in` page. I sign in (or create an account).
3. The "Allow access?" page shows which app is asking (`claude.ai/...` or `chatgpt.com/oauth/client.json`), and after the security review it also shows where I'll be sent back to.
4. After I click Allow, the app gets an access token made only for this `/mcp`, with my company in it, and uses it on every call.

Screenshots: `claude-signin.png` and `chatgpt-signin.png` (the consent page), `claude.png` (creating and listing a note in Claude) and `chatgpt.png` (ChatGPT listing the same note, because it's the same account).

## Security review (prompt 8)

- **Token checks, redirect URIs, CORS:** no changes needed. Better Auth only sends the code back to an exact, registered https (or localhost) address, and `/mcp` only accepts browser calls from its own site or localhost.
- **Fixed:** the Client ID Metadata Document fetcher let hosts with a trailing dot (`localhost.`, `printer.local.`) slip past its "public hosts only" check.
- **Fixed:** the Worker won't start if `BETTER_AUTH_SECRET` is missing or still the example value.
- **Fixed:** the consent page now shows where the app will send me after I allow it.
- **Tests:** `test/cimd-fetch.test.ts` checks that 301, 302, 303, 307 and 308 redirects are refused, that 304 Not Modified passes through (Better Auth revalidates a cached document with `If-None-Match`), and that private addresses are refused. There are 41 tests in total.
- **Left for later:** password guesses aren't rate-limited across Worker copies, and email addresses aren't verified.

## Deploying

Deployed as its own Worker, `learn-mcp-step-04` (version `fcfaef39`), so steps 1 to 3 stay live. `cf workers secrets update` fails with a 404 before a Worker's first deploy, so the first deploy set the secret with `npx cf deploy --secrets-file <temp file outside the repo>`, and the temp file was deleted afterwards.

## Project defence

Video: (add the link here)

## Practice

Practice: 1B, 2C, 3D, 4A, 5B, 6C, 7A, 8D, 9C, 10A, 11B, 12D, 13C, 14B, 15A (15/15)

## Reflection

- **What I learned:** How to add a Better Auth sign-in to an MCP server, so only signed-in users can use it and each tool call knows who is calling.
- **What was hard and how I got past it:** The material was new to me and hard to understand at first. Reading the step's resources helped me work through it.
- **What I'll learn next on my own:** I'll keep reading to understand OAuth and Better Auth more deeply.