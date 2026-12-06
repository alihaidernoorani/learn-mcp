import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// ⚠️ A DELIBERATELY BAD TOOL, for comparison only (see tool-design-comparison.md).
//
// This is what delete_note looks like when it's designed carelessly. It is
// never registered: src/index.ts does not import this file, so it is not
// deployed and no client ever sees it. Don't copy it.
//
// What's wrong with it, on purpose:
// - Vague name: "note" doesn't say what it does, so it matches nothing the
//   user types ("delete my note") when a client searches tools by name.
// - No title, no description: the model has to guess when to call it.
// - Loose schema: any string is accepted as an id, and "mode" is free text.
// - Reads and deletes in one tool: mode "del" deletes, anything else reads.
//   A typo or a guess for mode can delete a note the user only wanted to see.
// - No annotations: the host can't tell it may delete data, so it can't warn.
// - Throws when the note is missing, instead of a recoverable tool error.

export function registerBadNoteTool(server: McpServer): void {
  server.registerTool(
    "note",
    {
      inputSchema: z.object({
        id: z.string(),
        mode: z.string().optional(),
      }),
    },
    async ({ id, mode }) => {
      const value = await env.NOTES.get(`note:${id}`);
      if (value === null) {
        throw new Error("not found");
      }
      if (mode === "del") {
        await env.NOTES.delete(`note:${id}`);
        return { content: [{ type: "text", text: "ok" }] };
      }
      return { content: [{ type: "text", text: value }] };
    },
  );
}
