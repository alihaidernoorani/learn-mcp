import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// The factory builds a brand-new McpServer, with its tools, for every request.
// Nothing about a request is ever kept in module scope.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "0.1.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Say hello to a person by name. Use this when the user asks you to greet, welcome or say hi to someone. Returns a short, friendly greeting.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ali\"."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom's first MCP server.` }],
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time. Use this when the user asks what time or date it is, optionally in a specific place. If no timezone is given, the time is in UTC.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe(
            "An IANA timezone name such as \"Asia/Karachi\", \"Europe/London\" or \"America/New_York\". Leave it out to get UTC.",
          ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const timeZone = timezone ?? "UTC";
      try {
        const now = new Date();
        const formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
        return {
          content: [{ type: "text", text: `The current time in ${timeZone} is ${formatted}.` }],
        };
      } catch {
        // Intl throws a RangeError for an unknown timezone name.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${timeZone}" is not a valid IANA timezone. Try a name like "Asia/Karachi" or "UTC".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds only the factory, never
// request data. It answers requests at /mcp (its default route).
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      return handler(request, env, ctx);
    }
    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
