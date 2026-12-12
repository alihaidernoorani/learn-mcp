import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { signIn } from "./sign-in";

// These tests run in the real Workers runtime with local, in-memory copies of
// the NOTES KV namespace and the AUTH_DB database, so they never touch your
// Cloudflare account.

// /mcp needs a token now, so one test user signs in (OAuth, as Claude would)
// before the tests run, and every request below carries that token.
let token = "";
let keyPrefix = ""; // this user's own KV prefix: org:<orgId>:user:<userId>:note:
beforeAll(async () => {
  const me = await signIn();
  token = me.token;
  keyPrefix = `org:${me.orgId}:user:${me.userId}:note:`;
}, 30_000);

const PROTOCOL_VERSION = "2026-07-28";

type ToolResult = {
  jsonrpc: "2.0";
  id: number;
  result: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, any>;
    isError?: boolean;
  };
};

// One tools/call request to the Worker's /mcp endpoint, sent through
// the Worker's own fetch handler (no network, no wrangler dev needed).
async function callTool(id: number, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  return (await rpc(id, "tools/call", { name, arguments: args }, name)) as ToolResult;
}

// Any JSON-RPC request to /mcp, e.g. tools/call or tools/list.
async function rpc(id: number, method: string, params: Record<string, unknown>, toolName?: string): Promise<unknown> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In a test the request never crosses a network, so nothing fills in
      // Host. The handler rejects a missing Host (DNS-rebinding protection).
      Host: "localhost",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      // Streamable HTTP clients must accept both plain JSON and an SSE stream.
      Accept: "application/json, text/event-stream",
      // The 2026-07-28 spec has no session or handshake: every request says
      // which protocol version and method it is.
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": method,
      ...(toolName ? { "Mcp-Name": toolName } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "1.0.0" },
        },
      },
    }),
  });
  // On failure, show the server's error body, not just the status code.
  if (response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }
  return readJsonRpc(response);
}

// The server may answer with plain JSON or with a one-message SSE stream,
// so read either.
async function readJsonRpc(response: Response): Promise<unknown> {
  const body = await response.text();
  if (response.headers.get("content-type")?.includes("text/event-stream")) {
    const dataLine = body.split("\n").find((line) => line.startsWith("data:"));
    if (!dataLine) throw new Error(`No data line in SSE response: ${body}`);
    return JSON.parse(dataLine.slice("data:".length));
  }
  return JSON.parse(body);
}

const text = (r: ToolResult) => r.result.content[0]?.text ?? "";
const idFrom = (r: ToolResult): string | undefined => r.result.structuredContent?.note?.id;

describe("notes tools", () => {
  // 41 calls in one test; the first test also starts the local Workers runtime, so allow 30 seconds.
  it("creates 20 notes at once, and each one reads back with its own text", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Note ${i + 1}`);

    // Fire all 20 at once, so the requests overlap inside the Worker.
    const created = await Promise.all(
      titles.map((title, i) => callTool(i + 1, "create_note", { title, body: `Body of ${title}`, category: "todo" })),
    );

    const ids = created.map((r, i) => {
      expect(r.result.isError).toBeFalsy();
      expect(text(r)).toContain(`"${titles[i]}"`);
      const id = idFrom(r);
      expect(id).toBeDefined();
      // Hosts that only show the model the text (like Claude) still need the id.
      expect(text(r)).toContain(id!);
      return id!;
    });
    expect(new Set(ids).size).toBe(20);

    // Read them back at once: each note must have its own title and body.
    const read = await Promise.all(ids.map((id, i) => callTool(100 + i, "get_note", { id })));
    read.forEach((r, i) => {
      expect(r.result.isError).toBeFalsy();
      expect(text(r)).toContain(`"${titles[i]}"`);
      // The full body must be in the text too, not only in structuredContent.
      expect(text(r)).toContain(`Body of ${titles[i]}`);
      expect(r.result.structuredContent?.note).toMatchObject({
        id: ids[i],
        title: titles[i],
        body: `Body of ${titles[i]}`,
        category: "todo",
      });
    });

    // All 20 show up in the structured result when listing the "todo" category.
    const listed = await callTool(200, "list_notes", { category: "todo", limit: 50 });
    const listedIds = (listed.result.structuredContent?.notes as Array<{ id: string }>).map((n) => n.id);
    expect(listedIds).toEqual(expect.arrayContaining(ids));
    expect(listed.result.structuredContent?.totalMatching).toBe(listedIds.length);
    // ...and every id is in the text as well.
    for (const id of ids) expect(text(listed)).toContain(id);

    // The unfiltered list puts the ids in its text too.
    const all = await callTool(201, "list_notes", { limit: 50 });
    for (const id of ids) expect(text(all)).toContain(id);
  }, 30_000);

  it("deletes a note, and a deleted or unknown id is an error", async () => {
    const created = await callTool(1, "create_note", { title: "Temporary", body: "Delete me" });
    const id = idFrom(created)!;
    expect(text(created)).toContain("(general)");

    const deleted = await callTool(2, "delete_note", { id });
    expect(deleted.result.isError).toBeFalsy();
    expect(text(deleted)).toContain("Deleted note");
    expect(text(deleted)).toContain(id);
    expect(deleted.result.structuredContent).toEqual({ deleted: { id, title: "Temporary" } });

    const again = await callTool(3, "get_note", { id });
    expect(again.result.isError).toBe(true);

    const twice = await callTool(4, "delete_note", { id });
    expect(twice.result.isError).toBe(true);
  });

  it("rejects input that breaks the schema", async () => {
    const badId = await callTool(1, "get_note", { id: "not-a-uuid" });
    expect(badId.result.isError).toBe(true);

    const emptyTitle = await callTool(2, "create_note", { title: "   ", body: "x" });
    expect(emptyTitle.result.isError).toBe(true);

    const badCategory = await callTool(3, "create_note", { title: "t", body: "b", category: "secret" });
    expect(badCategory.result.isError).toBe(true);
  });

  it("marks read tools read-only and delete_note destructive", async () => {
    const listed = (await rpc(1, "tools/list", {})) as {
      result: { tools: Array<{ name: string; annotations?: Record<string, boolean>; outputSchema?: unknown }> };
    };
    const byName = Object.fromEntries(listed.result.tools.map((t) => [t.name, t]));

    expect(byName.list_notes?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.get_note?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(byName.create_note?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });

    // Every tool tells clients the shape of its structured result.
    for (const name of ["create_note", "list_notes", "get_note", "delete_note"]) {
      expect(byName[name]?.outputSchema).toBeDefined();
    }
  });

  it("gives errors the model can act on", async () => {
    const missing = "3f1b2c4d-1111-4222-8333-444455556666";

    // A missing note says what may have happened and which tool to call next.
    for (const tool of ["get_note", "delete_note"]) {
      const r = await callTool(1, tool, { id: missing });
      expect(r.result.isError).toBe(true);
      expect(text(r)).toContain(`No note has the id ${missing}`);
      expect(text(r)).toContain("Call list_notes");
    }

    // Bad input gets the schema's own message, with the fix in it.
    const badId = await callTool(2, "get_note", { id: "note-1" });
    expect(badId.result.isError).toBe(true);
    expect(text(badId)).toContain("Call list_notes to find it");

    const badCategory = await callTool(3, "create_note", { title: "t", body: "b", category: "secret" });
    expect(text(badCategory)).toContain("category must be one of: general, customer, order, todo");

    const badLimit = await callTool(4, "list_notes", { limit: 500 });
    expect(badLimit.result.isError).toBe(true);
    expect(text(badLimit)).toContain("limit must be a whole number from 1 to 50");

    const longTitle = await callTool(5, "create_note", { title: "x".repeat(101), body: "b" });
    expect(text(longTitle)).toContain("Shorten it");

    // A bad cursor never claims there are no notes.
    await callTool(6, "create_note", { title: "Exists", body: "b" });
    const badCursor = await callTool(7, "list_notes", { cursor: "not-a-real-cursor" });
    expect(text(badCursor)).not.toContain("no notes yet");
    expect(text(badCursor)).toContain("without a cursor");
  });

  it("turns a storage failure into a retryable error instead of crashing", async () => {
    // Plant a note that can't be read (not JSON) straight into the local KV.
    const broken = "0b0b0b0b-1111-4222-8333-444455556666";
    await env.NOTES.put(`${keyPrefix}${broken}`, "this is not JSON");

    const r = await callTool(1, "get_note", { id: broken });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toBe("Couldn't reach note storage just now. Try the same call again in a moment.");
  });
});

type RpcError = { jsonrpc: "2.0"; id: number; error: { code: number; message: string } };
type ResourceList = { result: { resources: Array<{ uri: string; name: string; mimeType?: string }> } };
type ResourceRead = { result: { contents: Array<{ uri: string; mimeType?: string; text: string }> } };

describe("notes as resources", () => {
  it("lists a new note as note://{id} and reads back its text", async () => {
    const created = await callTool(1, "create_note", {
      title: "Acme renewal",
      body: "Acme wants a quote for 200 units by Friday.",
      category: "customer",
    });
    const id = idFrom(created)!;

    const listed = (await rpc(2, "resources/list", {})) as ResourceList;
    const entry = listed.result.resources.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Acme renewal", mimeType: "text/markdown" });

    const read = (await rpc(3, "resources/read", { uri: `note://${id}` }, `note://${id}`)) as ResourceRead;
    expect(read.result.contents[0]?.uri).toBe(`note://${id}`);
    expect(read.result.contents[0]?.text).toContain("# Acme renewal");
    expect(read.result.contents[0]?.text).toContain("Acme wants a quote for 200 units by Friday.");
  });

  it("publishes the note://{id} template", async () => {
    const r = (await rpc(1, "resources/templates/list", {})) as {
      result: { resourceTemplates: Array<{ uriTemplate: string }> };
    };
    expect(r.result.resourceTemplates.map((t) => t.uriTemplate)).toContain("note://{id}");
  });

  it("drops a deleted note from the list, and reading it is 'resource not found'", async () => {
    const id = idFrom(await callTool(1, "create_note", { title: "Temp", body: "Delete me." }))!;
    await callTool(2, "delete_note", { id });

    const listed = (await rpc(3, "resources/list", {})) as ResourceList;
    expect(listed.result.resources.some((r) => r.uri === `note://${id}`)).toBe(false);

    for (const uri of [`note://${id}`, "note://not-a-uuid"]) {
      const r = (await rpc(4, "resources/read", { uri }, uri)) as RpcError;
      expect(r.error.code).toBe(-32602);
      expect(r.error.message).toMatch(/not found/i);
    }
  });

  it("accepts a subscriptions/listen stream for resource list changes", async () => {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 99,
        method: "subscriptions/listen",
        params: {
          notifications: { resourcesListChanged: true },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "1.0.0" },
          },
        },
      }),
    });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();

    // Reads SSE frames until one carries the wanted method.
    let buffered = "";
    async function nextMethod(method: string): Promise<Record<string, any>> {
      for (;;) {
        for (const frame of buffered.split("\n\n").slice(0, -1)) {
          buffered = buffered.slice(frame.length + 2);
          const data = frame.split("\n").find((l) => l.startsWith("data:"));
          if (!data) continue;
          const msg = JSON.parse(data.slice("data:".length));
          if (msg.method === method) return msg;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error(`Stream ended before ${method}`);
        buffered += value;
      }
    }

    const ack = await nextMethod("notifications/subscriptions/acknowledged");
    expect(ack.params.notifications).toEqual({ resourcesListChanged: true });

    // The ack proves the server advertises resources.listChanged; the server
    // drops any kind of change it doesn't advertise from the ack.
    // Seeing a list_changed arrive needs a second request to write into this
    // stream. The test runtime forbids one request touching another request's
    // stream, so that part is checked by hand with curl against npm run dev.
    await reader.cancel();
  });
});

type PromptGet = { result: { messages: Array<{ role: string; content: { type: string; text: string } }> } };

describe("summarize_notes prompt", () => {
  it("is listed with an optional tag argument", async () => {
    const r = (await rpc(1, "prompts/list", {})) as {
      result: { prompts: Array<{ name: string; arguments?: Array<{ name: string; required?: boolean }> }> };
    };
    const prompt = r.result.prompts.find((p) => p.name === "summarize_notes");
    expect(prompt?.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("without a tag, asks the model to summarize every note with the notes tools and resources", async () => {
    const r = (await rpc(1, "prompts/get", { name: "summarize_notes" }, "summarize_notes")) as PromptGet;
    const message = r.result.messages[0]!;
    expect(message.role).toBe("user");
    expect(message.content.text).toContain("all my notes");
    expect(message.content.text).toContain("list_notes");
    expect(message.content.text).toContain("get_note");
    expect(message.content.text).toContain("note://{id}");
  });

  it("with a tag, limits the summary to that category", async () => {
    const r = (await rpc(1, "prompts/get", { name: "summarize_notes", arguments: { tag: "todo" } }, "summarize_notes")) as PromptGet;
    expect(r.result.messages[0]!.content.text).toContain('list_notes with category "todo"');
  });

  it("rejects a tag that isn't a category", async () => {
    const r = (await rpc(1, "prompts/get", { name: "summarize_notes", arguments: { tag: "urgent" } }, "summarize_notes")) as RpcError;
    expect(r.error.code).toBe(-32602);
    expect(r.error.message).toContain("tag must be one of");
  });
});
