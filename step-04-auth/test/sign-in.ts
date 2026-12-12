import { exports } from "cloudflare:workers";

// Signs a new test user in the way Claude or ChatGPT would, and returns the
// access token for /mcp. Every step goes through the Worker's own fetch
// handler, so there is no network and no browser:
//   1. register an app (Dynamic Client Registration)
//   2. start OAuth at /oauth2/authorize (it sends us to /sign-in)
//   3. sign up with email + password, as the sign-in page does
//   4. approve on the consent page
//   5. swap the code for a token at /oauth2/token (with PKCE)

const BASE = "http://localhost:5173"; // BETTER_AUTH_URL in tests (cloudflare.config.ts)
const REDIRECT = "http://127.0.0.1:9999/callback";
const RESOURCE = `${BASE}/mcp`;

async function call(path: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers);
  headers.set("Host", "localhost:5173");
  if (init.cookie) {
    headers.set("Cookie", init.cookie);
    // Better Auth checks the Origin of cookie requests (CSRF protection).
    headers.set("Origin", BASE);
  }
  const response = await exports.default.fetch(`${BASE}${path}`, { ...init, headers, redirect: "manual" });
  // A redirect (as a browser would get from /oauth2/authorize) carries the
  // next page in Location; JSON answers carry it in `url`.
  const location = response.headers.get("Location");
  if (response.status >= 300 && response.status < 400 && location) {
    return { response, json: { url: location } as Record<string, any> };
  }
  const body = await response.text();
  if (!response.ok) throw new Error(`${path} -> HTTP ${response.status}: ${body}`);
  return { response, json: JSON.parse(body) as Record<string, any> };
}

// The signed part of a page URL's query, as the sign-in and consent pages send it.
function signedQuery(url: string) {
  const params = new URL(url, BASE).searchParams;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of params) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
  return out.toString();
}

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export interface SignedIn {
  token: string;
  userId: string;
  orgId: string;
  email: string;
}

const PASSWORD = "password-1234";

/** Signs up a brand-new user (who gets a personal company) and connects. */
export function signIn(name = "Test user"): Promise<SignedIn> {
  return connect({ email: `${crypto.randomUUID()}@example.com`, name, isNew: true });
}

/**
 * Signs an existing user in again and connects, e.g. after they joined
 * another company: the new session, and so the new token, names the company
 * they belong to now.
 */
export function signInAgain(who: SignedIn): Promise<SignedIn> {
  return connect({ email: who.email, name: "", isNew: false });
}

async function connect({ email, name, isNew }: { email: string; name: string; isNew: boolean }): Promise<SignedIn> {
  // 1. Register an app.
  const { json: client } = await call("/api/auth/oauth2/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Notes test client",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });

  // 2. Start OAuth with PKCE.
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: "openid profile email offline_access",
    state: "test",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  const { json: toSignIn } = await call(`/api/auth/oauth2/authorize?${authorize}`);

  // 3. Sign up (which signs in), or sign in, from the sign-in page.
  const signUp = await call(isNew ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: PASSWORD,
      ...(isNew ? { name } : {}),
      oauth_query: signedQuery(toSignIn.url),
    }),
  });
  const cookie = signUp.response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

  // 4. Approve on the consent page.
  const { json: approved } = await call("/api/auth/oauth2/consent", {
    method: "POST",
    cookie,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accept: true, oauth_query: signedQuery(signUp.json.url) }),
  });
  const code = new URL(approved.url).searchParams.get("code")!;

  // 5. Code -> token. Real MCP clients send no cookies here.
  const { json: tokens } = await call("/api/auth/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });

  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { token: tokens.access_token, userId: claims.sub, orgId: claims.org_id, email };
}
