import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { auth } from "./auth";
import { mcpResource } from "./auth-options";
import type { Caller } from "./caller";

const RESOURCE = mcpResource(env.BETTER_AUTH_URL);

// A JSON-RPC error with an HTTP status, for requests that have a valid token
// but still may not use the server.
function refuse(status: number, message: string) {
  return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }, { status });
}

// Wraps the MCP handler so every /mcp request must carry a valid token.
//
// requireMcpAuth (from @better-auth/mcp) checks the Bearer token's signature
// against our own signing keys, its issuer, its expiry, and that its audience
// is exactly our /mcp URL (a token made for another server is refused). With
// no token, or a bad one, it answers 401 with
//   WWW-Authenticate: Bearer resource_metadata="<base>/.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find our sign-in server and start OAuth.
//
// Then, on every request, we read the user's current role in the company
// named in the token from D1's member table. The token is only checked, not
// trusted for the role: if an admin removes or demotes someone, the very
// next call sees it.
export function protectMcp(mcp: (request: Request, authInfo: AuthInfo) => Promise<Response>) {
  return requireMcpAuth(
    auth,
    async (request, claims) => {
      const userId = typeof claims.sub === "string" ? claims.sub : undefined;
      const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
      if (!userId || !orgId) return refuse(403, "This token isn't linked to a user and a company. Reconnect the server.");

      const member = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
        .bind(userId, orgId)
        .first<{ role: string }>();
      if (!member) return refuse(403, "You're no longer a member of this company. Ask its admin, or reconnect the server.");

      // Better Auth's organization plugin also knows "owner"; we treat it as admin.
      const role: Caller["role"] = member.role === "admin" || member.role === "owner" ? "admin" : "member";
      const caller: Caller = { userId, orgId, role };

      const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
      return mcp(request, {
        token,
        clientId: String(claims.client_id ?? claims.azp ?? ""),
        scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        resource: new URL(RESOURCE),
        extra: { caller },
      });
    },
    // Must match mcp({ resource }) in auth-options.ts.
    { resource: RESOURCE },
  );
}
