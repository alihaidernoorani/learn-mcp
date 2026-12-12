import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { signIn } from "./sign-in";

// /mcp behind sign-in: no token means 401 with the discovery pointer, a token
// tells the tools who is calling, and the role is read fresh on every call.

const PROTOCOL_VERSION = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "auth-test", version: "1.0.0" },
};

function whoAmI(token?: string) {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "who_am_i",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "who_am_i", arguments: {}, _meta: META },
    }),
  });
}

async function json(response: Response) {
  const body = await response.text();
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : body);
}

const setRole = (userId: string, role: string) =>
  env.AUTH_DB.prepare("UPDATE member SET role = ? WHERE userId = ?").bind(role, userId).run();

describe("/mcp needs a token", () => {
  it("answers 401 with a pointer to the discovery document when there's no token", async () => {
    const response = await whoAmI();
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(
      'resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("answers 401 to a token it didn't issue", async () => {
    const response = await whoAmI("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.not-a-real-signature");
    expect(response.status).toBe(401);
  });

  it("publishes the discovery documents Claude and ChatGPT read", async () => {
    const pr = await (await exports.default.fetch("http://localhost:5173/.well-known/oauth-protected-resource/mcp")).json<any>();
    expect(pr.resource).toBe("http://localhost:5173/mcp");
    expect(pr.authorization_servers).toEqual(["http://localhost:5173/api/auth"]);
    const as = await (
      await exports.default.fetch("http://localhost:5173/.well-known/oauth-authorization-server/api/auth")
    ).json<any>();
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
    expect(as.registration_endpoint).toBeDefined();
  });
});

describe("the caller inside tools", () => {
  it("gives tools the user, their personal company (from the token) and their role", async () => {
    const me = await signIn("Ada");
    const r = await json(await whoAmI(me.token));
    expect(r.result.structuredContent).toEqual({ userId: me.userId, orgId: me.orgId, role: "admin" });
  }, 30_000);

  it("reads the role again on every call, so a demotion counts at once", async () => {
    const me = await signIn("Bea");
    await setRole(me.userId, "member");
    const r = await json(await whoAmI(me.token));
    expect(r.result.structuredContent.role).toBe("member");
  }, 30_000);

  it("refuses with 403 once the user is removed from the company, even with a valid token", async () => {
    const me = await signIn("Cy");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(me.userId).run();
    const response = await whoAmI(me.token);
    expect(response.status).toBe(403);
    expect((await json(response)).error.message).toMatch(/no longer a member/);
  }, 30_000);
});
