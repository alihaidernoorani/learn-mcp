import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const PROTOCOL_VERSION = "2026-07-28";

// One JSON-RPC tools/call request to the Worker's /mcp endpoint, sent through
// the Worker's own fetch handler (no network, no wrangler dev needed).
async function callGreet(id: number, name: string): Promise<unknown> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // In a test the request never crosses a network, so nothing fills in
      // Host. The handler rejects a missing Host (DNS-rebinding protection).
      Host: "localhost",
      "Content-Type": "application/json",
      // Streamable HTTP clients must accept both plain JSON and an SSE stream.
      Accept: "application/json, text/event-stream",
      // The 2026-07-28 spec has no session or handshake: every request says
      // which protocol version and method it is.
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name: "greet",
        arguments: { name },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "concurrency-test", version: "1.0.0" },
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

describe("greet under concurrent load", () => {
  it("answers 20 concurrent calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i + 1}`);

    // Fire all 20 at once, so the requests overlap inside the Worker.
    const results = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    results.forEach((result, i) => {
      // Each reply must carry its own request id and its own name, and no other
      // request's name. A shared server or shared state would mix these up.
      expect(result).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: {
          content: [{ type: "text", text: `Hello, ${names[i]}! Welcome to Stockroom's first MCP server.` }],
        },
      });
      const text = JSON.stringify(result);
      for (const other of names) {
        if (other !== names[i]) expect(text).not.toContain(`${other}!`);
      }
    });
  });
});
