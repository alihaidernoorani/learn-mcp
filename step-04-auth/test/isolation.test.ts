import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type SignedIn, signIn, signInAgain } from "./sign-in";

// Each user sees only their own notes, and only admins may list the company's
// members. Every test signs in real users (each gets a personal company).

const PROTOCOL_VERSION = "2026-07-28";

type ToolResult = {
  result: { content: Array<{ text: string }>; structuredContent?: Record<string, any>; isError?: boolean };
};

async function rpc(token: string, method: string, params: Record<string, unknown>, name?: string): Promise<any> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(name ? { "Mcp-Name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "isolation-test", version: "1.0.0" },
        },
      },
    }),
  });
  const body = await response.text();
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(data ? data.slice(5) : body);
}

const tool = (who: SignedIn, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> =>
  rpc(who.token, "tools/call", { name, arguments: args }, name);

const text = (r: ToolResult) => r.result.content[0]?.text ?? "";

// Puts `who` into `company` with `role`, as an admin inviting them would.
async function addToCompany(who: SignedIn, company: string, role: "admin" | "member") {
  await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?").bind(who.userId).run();
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), company, who.userId, role, new Date().toISOString())
    .run();
}

describe("each user sees only their own notes", () => {
  it("keeps one user's note out of another user's reach", async () => {
    const ann = await signIn("Ann");
    const ben = await signIn("Ben");

    const created = await tool(ann, "create_note", { title: "Ann's secret", body: "Only for Ann." });
    const id = created.result.structuredContent?.note.id as string;

    // Ann's note is stored under her company and user id.
    const key = `org:${ann.orgId}:user:${ann.userId}:note:${id}`;
    expect(await env.NOTES.get(key)).not.toBeNull();

    // Ben knows the id but can't read it, as a tool or as a resource...
    const read = await tool(ben, "get_note", { id });
    expect(read.result.isError).toBe(true);
    expect(text(read)).toContain(`No note has the id ${id}`);
    const resource = await rpc(ben.token, "resources/read", { uri: `note://${id}` }, `note://${id}`);
    expect(resource.error.message).toMatch(/not found/i);

    // ...can't see it in his lists...
    const list = await tool(ben, "list_notes", { limit: 50 });
    expect(list.result.structuredContent?.notes).toEqual([]);
    const resources = await rpc(ben.token, "resources/list", {});
    expect(resources.result.resources).toEqual([]);

    // ...and can't delete it.
    const del = await tool(ben, "delete_note", { id });
    expect(del.result.isError).toBe(true);
    expect(await env.NOTES.get(key)).not.toBeNull();

    // Ann still has it.
    expect(text(await tool(ann, "get_note", { id }))).toContain("Only for Ann.");
  }, 60_000);

  it("keeps notes apart even for two users in the same company", async () => {
    const admin = await signIn("Cara");
    const colleague = await signIn("Dev");
    await addToCompany(colleague, admin.orgId, "member");
    // Their old token names their old company, so they reconnect for the new one.
    const colleagueNow = await signInAgain(colleague);
    expect(colleagueNow.orgId).toBe(admin.orgId);

    const created = await tool(admin, "create_note", { title: "Admin draft", body: "Not shared." });
    const id = created.result.structuredContent?.note.id as string;
    const read = await tool(colleagueNow, "get_note", { id });
    expect(read.result.isError).toBe(true);
  }, 60_000);
});

describe("list_company_members is for admins only", () => {
  it("lists the company's people for an admin", async () => {
    const eve = await signIn("Eve");
    const finn = await signIn("Finn");
    await addToCompany(finn, eve.orgId, "member");

    const r = await tool(eve, "list_company_members");
    expect(r.result.isError).toBeFalsy();
    const members = r.result.structuredContent?.members as Array<{ userId: string; role: string }>;
    expect(members.map((m) => [m.userId, m.role])).toEqual(
      expect.arrayContaining([
        [eve.userId, "admin"],
        [finn.userId, "member"],
      ]),
    );
    expect(members).toHaveLength(2);
  }, 60_000);

  it("refuses a member with a clear 403-style error, even when they call it by name", async () => {
    const gus = await signIn("Gus");
    const hal = await signIn("Hal");
    await addToCompany(hal, gus.orgId, "member");
    // Reconnect, so the token names Gus's company.
    const halNow = await signInAgain(hal);
    expect(halNow.orgId).toBe(gus.orgId);

    const r = await tool(halNow, "list_company_members");
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("Forbidden (403)");
    expect(text(r)).toContain("only for company admins");
    expect(r.result.structuredContent).toBeUndefined();
  }, 60_000);
});
