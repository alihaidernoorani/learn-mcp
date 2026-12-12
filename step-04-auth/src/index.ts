import { env } from "cloudflare:workers";
import { type McpRequestContext, McpServer, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { auth } from "./auth";
import { consentPage, signInPage } from "./pages";
import { type Caller, callerFrom } from "./caller";
import { protectMcp } from "./mcp-guard";

// Notes live in Workers KV (the NOTES binding), never in this Worker's memory.
// Cloudflare runs many copies of the Worker and can restart any of them, so a
// note kept in a variable would be missing from the copy that answers the next
// call. Every copy reads the same KV namespace.
//
// Each note is stored under the key "org:<orgId>:user:<userId>:note:<id>":
// the company and user come from the verified token (see mcp-guard.ts), never
// from a tool argument. Every read, write and list uses only the caller's own
// prefix, so one user can't reach another user's notes, even with the right
// note id: the key they would build is a different key. Its title, category and
// creation time are also kept in the key's metadata, so list_notes can show a
// list without reading every note's body.
//
// Errors never throw out of a tool. Every failure comes back as a tool result
// with isError: true and one sentence that tells the model what to do next:
// bad input gets the schema's own message, a missing note points to list_notes,
// and a storage failure says to try again (the real error goes to the log).
//
// Every tool returns its result twice: as typed data in structuredContent
// (checked against the tool's outputSchema) and as text in content. Some hosts
// (Claude among them) show the model only the text, so the text must carry
// everything the model needs next: ids, and a note's full body.
//
// Each note is also a resource at note://<id>. A resource is the same data,
// but chosen differently: the model decides when to call a tool, while the
// app or the user decides which resources to attach to the chat.

// The start of every key that belongs to this caller.
const notePrefix = (c: Caller) => `org:${c.orgId}:user:${c.userId}:note:`;
const CATEGORIES = ["general", "customer", "order", "todo"] as const;
const CATEGORY_ERROR = `category must be one of: ${CATEGORIES.join(", ")}.`;

// Shapes of the data the tools return. The types are inferred from them.
// The text for a failed call: isError tells the host and the model that the
// call failed, and the sentence says how to recover.
function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

const CURSOR_RESTART = "Call list_notes without a cursor to start again from the first page.";
const CURSOR_ERROR = `That cursor is invalid or has expired. ${CURSOR_RESTART}`;
const STORAGE_ERROR = "Couldn't reach note storage just now. Try the same call again in a moment.";

// Runs a tool's work and turns any unexpected failure (KV down, a stored note
// that can't be read) into a recoverable tool error instead of a thrown one.
async function withStorage<T>(tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (err) {
    // The details are for you, in the Worker's logs, not for the model.
    console.error(`${tool} failed`, err);
    return toolError(STORAGE_ERROR);
  }
}

// One line per note in a list, with the id the model needs for get_note or delete_note.
const noteLine = (n: NoteSummary) => `- ${n.id}: "${n.title}" (${n.category}, created ${n.createdAt})`;

const notFound = (id: string) =>
  toolError(
    `No note has the id ${id}. It may have been deleted. Call list_notes to see the notes that exist and their ids.`,
  );

const noteSummarySchema = z.object({
  id: z.uuid().describe("The note's id."),
  title: z.string().describe("The note's title."),
  category: z.enum(CATEGORIES).describe("The note's category."),
  createdAt: z.iso.datetime().describe("When the note was created, in ISO 8601 (UTC)."),
});
const noteSchema = noteSummarySchema.extend({
  body: z.string().describe("The full text of the note."),
});

type NoteSummary = z.infer<typeof noteSummarySchema>;
type Note = z.infer<typeof noteSchema>;
type NoteMetadata = Omit<NoteSummary, "id">;

const noteId = z
  .uuid({ error: "id must be a note id (a UUID) from create_note or list_notes. Call list_notes to find it." })
  .describe("The note's id, a UUID returned by create_note or list_notes.");

const NOTE_URI_PREFIX = "note://";
const noteUri = (id: string) => NOTE_URI_PREFIX + id;

// The resource's text: a small Markdown page with the note's details and its body.
const noteMarkdown = (n: Note) =>
  `# ${n.title}\n\nCategory: ${n.category} · Created: ${n.createdAt} · Id: ${n.id}\n\n${n.body}\n`;

// Tells listening clients that the list of note resources has changed, so they
// can call resources/list again. Called after a note is created or deleted.
//
// The notice only reaches clients that have a subscriptions/listen stream open
// on this same handler, in this same copy of the Worker: the handler's event
// bus lives in that copy's memory. Cloudflare may run many copies, and a
// stream open on another copy hears nothing. That's fine here, because the
// notice is only a hint to refresh: a client that misses it still gets the
// current list the next time it calls resources/list, and nothing is lost.
function notifyNotesChanged() {
  handler.notify.resourcesChanged();
}

// The factory builds a brand-new McpServer, with its tools, for every request.
// Nothing about a request is ever kept in module scope.
//
// The handler passes it the request's verified AuthInfo, so the tools below
// can use `caller`: the user, their company and their current role.
function createServer({ authInfo }: McpRequestContext): McpServer {
  const caller = callerFrom(authInfo);
  // Every note key this request may touch starts with this.
  const KEY_PREFIX = notePrefix(caller);
  const server = new McpServer({ name: "learn-mcp-step-04", version: "0.1.0" });

  server.registerTool(
    "who_am_i",
    {
      title: "Who am I?",
      description:
        "Shows who is signed in to the notes server: their user id, the company they connected for, and their role there (admin or member).",
      inputSchema: z.object({}),
      outputSchema: z.object({
        userId: z.string().describe("The signed-in user's id."),
        orgId: z.string().describe("The company this connection is for."),
        role: z.enum(["admin", "member"]).describe("The user's current role in that company."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => ({
      structuredContent: { ...caller },
      content: [
        {
          type: "text",
          text: `Signed in as user ${caller.userId}, for company ${caller.orgId}, with the role "${caller.role}".`,
        },
      ],
    }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in your company with their email and role. Only company admins may use this; for members it returns a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string().describe("The member's user id."),
            name: z.string().describe("The member's name."),
            email: z.string().describe("The member's email address."),
            role: z.string().describe("Their role in the company: admin or member."),
            joinedAt: z.string().describe("When they joined the company."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role check runs on the server, on every call. Hiding the tool from
      // members wouldn't be enough: anyone who knows its name could still
      // call it. caller.role was read from D1 for this very request.
      if (caller.role !== "admin") {
        return toolError(
          'Forbidden (403): list_company_members is only for company admins, and your role here is "member". Ask an admin of your company if you need the member list.',
        );
      }
      return withStorage("list_company_members", async () => {
        // Only the caller's own company (from the token), never one the model names.
        const { results } = await env.AUTH_DB.prepare(
          `SELECT u.id AS userId, u.name AS name, u.email AS email, m.role AS role, m.createdAt AS joinedAt
             FROM member m JOIN user u ON u.id = m.userId
            WHERE m.organizationId = ?
            ORDER BY m.createdAt`,
        )
          .bind(caller.orgId)
          .all<{ userId: string; name: string; email: string; role: string; joinedAt: string | number }>();
        const members = results.map((m) => ({
          ...m,
          joinedAt: new Date(typeof m.joinedAt === "number" ? m.joinedAt : String(m.joinedAt)).toISOString(),
        }));
        return {
          structuredContent: { members },
          content: [
            {
              type: "text" as const,
              text: [
                `Your company has ${members.length} member${members.length === 1 ? "" : "s"}:`,
                ...members.map((m) => `- ${m.name} <${m.email}> (${m.role}), id ${m.userId}`),
              ].join("\n"),
            },
          ],
        };
      });
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note with a title and body. Use this when the user wants to write down, save, remember or jot down something new. Returns the new note's id. It always creates a new note and never changes an existing one.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1, { error: "title can't be empty. Give the note a short title." })
          .max(100, { error: "title must be 100 characters or fewer. Shorten it and put the rest in body." })
          .describe('A short title for the note, 1 to 100 characters, for example "Call Acme about order 1042".'),
        body: z
          .string()
          .trim()
          .min(1, { error: "body can't be empty. Put the note's text in body." })
          .max(5000, { error: "body must be 5,000 characters or fewer. Shorten it or split it into two notes." })
          .describe("The full text of the note, 1 to 5,000 characters."),
        category: z
          .enum(CATEGORIES, { error: CATEGORY_ERROR })
          .default("general")
          .describe(
            'What the note is about: "customer" for a customer, "order" for an order, "todo" for a task, otherwise "general".',
          ),
      }),
      outputSchema: z.object({ note: noteSummarySchema.describe("The note that was created.") }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Each call makes another note, so a retry is not harmless.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, category }) =>
      withStorage("create_note", async () => {
        const note: Note = {
          id: crypto.randomUUID(),
          title,
          body,
          category,
          createdAt: new Date().toISOString(),
        };
        const metadata: NoteMetadata = { title, category, createdAt: note.createdAt };
        await env.NOTES.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata });
        notifyNotesChanged();
        const summary: NoteSummary = { id: note.id, ...metadata };
        return {
          content: [{ type: "text", text: `Created note "${note.title}" (${note.category}) with id ${note.id}.` }],
          structuredContent: { note: summary },
        };
      }),
  );

  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved notes with their id, title, category and creation time, but not their full text. Use this when the user wants to see, browse or find their notes, or when you need a note's id and the user has not given one. Optionally filter by category. To read one note's full text, use get_note.",
      inputSchema: z.object({
        category: z
          .enum(CATEGORIES, { error: CATEGORY_ERROR })
          .optional()
          .describe("Only list notes in this category. Leave it out to list every category."),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be a whole number from 1 to 50." })
          .max(50, { error: "limit must be a whole number from 1 to 50." })
          .default(20)
          .describe("How many notes to return, 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .min(1)
          .max(1024)
          .optional()
          .describe(
            "The cursor from the previous list_notes result, to get the next page. Leave it out for the first page. Ignored when category is set.",
          ),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummarySchema).describe("The notes on this page, without their full text."),
        nextCursor: z
          .string()
          .optional()
          .describe("Pass this as cursor to get the next page. Missing when there are no more notes."),
        totalMatching: z
          .number()
          .int()
          .optional()
          .describe("With a category filter: how many notes match in total, which may be more than returned."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ category, limit, cursor }) =>
      withStorage("list_notes", async () => {
        const toNote = (key: KVNamespaceListKey<NoteMetadata>): NoteSummary[] =>
          key.metadata ? [{ id: key.name.slice(KEY_PREFIX.length), ...key.metadata }] : [];

        if (!category) {
          // No filter: KV pages the notes for us, `limit` at a time.
          let page: KVNamespaceListResult<NoteMetadata>;
          try {
            page = await env.NOTES.list<NoteMetadata>({ prefix: KEY_PREFIX, limit, cursor });
          } catch (err) {
            // KV rejects a cursor it didn't issue or that has expired.
            if (cursor) {
              console.error("list_notes: cursor rejected", err);
              return toolError(CURSOR_ERROR);
            }
            throw err;
          }
          const notes = page.keys.flatMap(toNote);
          const nextCursor = page.list_complete ? undefined : page.cursor;
          const text =
            notes.length === 0
              ? cursor
                ? `No notes found from this cursor. ${CURSOR_RESTART}`
                : "There are no notes yet."
              : `${notes.length} note(s):\n${notes.map(noteLine).join("\n")}` +
                (nextCursor ? `\nThere are more notes: call list_notes again with cursor "${nextCursor}".` : "");
          return {
            content: [{ type: "text", text }],
            structuredContent: nextCursor ? { notes, nextCursor } : { notes },
          };
        }

        // With a category: KV can only filter by key prefix, not by metadata,
        // so read every page and keep the matches. Fine for a notes app.
        const matches: NoteSummary[] = [];
        let next: string | undefined;
        do {
          const page: KVNamespaceListResult<NoteMetadata> = await env.NOTES.list<NoteMetadata>({
            prefix: KEY_PREFIX,
            cursor: next,
          });
          matches.push(...page.keys.flatMap(toNote).filter((n) => n.category === category));
          next = page.list_complete ? undefined : page.cursor;
        } while (next);

        const notes = matches.slice(0, limit);
        // A cursor only pages the unfiltered list, so say so rather than drop it silently.
        const ignored = cursor
          ? " The cursor was ignored, because with a category every matching note is searched at once."
          : "";
        const text =
          (matches.length === 0
            ? `No notes in the "${category}" category.`
            : matches.length > notes.length
              ? `Showing ${notes.length} of ${matches.length} "${category}" notes. Raise limit (up to 50) to see more.\n${notes.map(noteLine).join("\n")}`
              : `${notes.length} "${category}" note(s):\n${notes.map(noteLine).join("\n")}`) + ignored;
        return {
          content: [{ type: "text", text }],
          structuredContent: { notes, totalMatching: matches.length },
        };
      }),
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read one note in full (title, body, category and creation time) by its id. Use this when the user wants to open, read or see the details of a specific note. If you do not have the note's id, call list_notes first to find it.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({ note: noteSchema.describe("The full note.") }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ id }) =>
      withStorage("get_note", async () => {
        const note = await env.NOTES.get<Note>(KEY_PREFIX + id, "json");
        if (!note) return notFound(id);
        return {
          content: [
            {
              type: "text",
              text: `"${note.title}" (${note.category}, created ${note.createdAt}, id ${note.id})\n\n${note.body}`,
            },
          ],
          structuredContent: { note },
        };
      }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its id. Use this only when the user clearly asks to delete or remove a specific note. If you do not have the note's id, call list_notes first to find it.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({
        deleted: z
          .object({ id: z.uuid(), title: z.string() })
          .describe("The id and title of the note that was deleted."),
      }),
      annotations: {
        readOnlyHint: false,
        // The note is gone for good, so hosts should ask the user first.
        destructiveHint: true,
        // Deleting the same note twice changes nothing more.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }) =>
      withStorage("delete_note", async () => {
        const key = KEY_PREFIX + id;
        const note = await env.NOTES.get<Note>(key, "json");
        if (!note) return notFound(id);
        await env.NOTES.delete(key);
        notifyNotesChanged();
        return {
          content: [{ type: "text", text: `Deleted note "${note.title}" (id ${id}).` }],
          structuredContent: { deleted: { id, title: note.title } },
        };
      }),
  );

  // Every note as a resource. One template, note://{id}, covers all of them.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // resources/list: one entry per note, built from the key metadata, so
      // listing never reads a note's body.
      list: async () => {
        const resources = [];
        let cursor: string | undefined;
        try {
          do {
            const page: KVNamespaceListResult<NoteMetadata> = await env.NOTES.list<NoteMetadata>({
              prefix: KEY_PREFIX,
              cursor,
            });
            for (const key of page.keys) {
              if (!key.metadata) continue;
              const id = key.name.slice(KEY_PREFIX.length);
              resources.push({
                uri: noteUri(id),
                name: key.metadata.title,
                title: key.metadata.title,
                description: `A ${key.metadata.category} note, created ${key.metadata.createdAt}.`,
                mimeType: "text/markdown",
              });
            }
            cursor = page.list_complete ? undefined : page.cursor;
          } while (cursor);
        } catch (err) {
          console.error("resources/list failed", err);
          throw new ProtocolError(ProtocolErrorCode.InternalError, STORAGE_ERROR);
        }
        return { resources };
      },
    }),
    {
      title: "Note",
      description: "One saved note: its title, category, creation time and full text, as Markdown.",
      mimeType: "text/markdown",
    },
    // resources/read: the note's full text. An unknown id is "resource not found".
    async (uri, { id }) => {
      const noteIdText = Array.isArray(id) ? id[0] : id;
      if (!noteIdText || !z.uuid().safeParse(noteIdText).success) throw new ResourceNotFoundError(uri.href);
      let note: Note | null;
      try {
        note = await env.NOTES.get<Note>(KEY_PREFIX + noteIdText, "json");
      } catch (err) {
        console.error("resources/read failed", err);
        throw new ProtocolError(ProtocolErrorCode.InternalError, STORAGE_ERROR);
      }
      if (!note) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: noteMarkdown(note) }] };
    },
  );

  // A prompt is a ready-made message the user picks, often from a "/" menu.
  // It reads no notes itself: it only writes the request, and the model then
  // uses the tools and resources above to do the work.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Ask for a short summary of your saved notes, optionally only one category (tag): general, customer, order or todo.",
      argsSchema: z.object({
        // Notes have a category, not free-form tags, so the "tag" is a category.
        // Prompt arguments always arrive as text, and these are all text values.
        tag: z
          .enum(CATEGORIES, { error: `tag must be one of: ${CATEGORIES.join(", ")}. Leave it empty for all notes.` })
          .optional()
          .describe("Only summarize notes in this category: general, customer, order or todo. Leave empty for all."),
      }),
    },
    ({ tag }) => {
      const which = tag ? `my "${tag}" notes` : "all my notes";
      const listStep = tag
        ? `Call list_notes with category "${tag}" and limit 50 to find them.`
        : "Call list_notes with limit 50 to find them. If it returns a nextCursor, call it again with that cursor until you have every note.";
      return {
        description: `Summarize ${which}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Please summarize ${which} from the Stockroom notes server.`,
                "",
                `1. ${listStep}`,
                "2. Read each note's full text with get_note, or read its note://{id} resource if it is already attached to this chat.",
                "3. Write a short summary: open to-dos first, then what is going on with each customer and order, then anything else worth knowing. Mention each note's title.",
                "",
                "Only use what the notes say. If there are no notes, say so. Don't create or delete any notes.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds only the factory, never
// request data. It answers requests at /mcp (its default route).
const handler = createMcpHandler(createServer);

// /mcp behind sign-in: the guard checks the token, finds the caller, and only
// then hands the request to the MCP handler with the caller attached.
const protectedMcp = protectMcp((request, authInfo) => handler.fetch(request, { authInfo }));

export default {
  fetch(request, env, ctx): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/mcp") {
      return protectedMcp(request);
    }
    // Better Auth: sign-in, sign-up, the OAuth endpoints (/api/auth/oauth2/*),
    // client registration, the signing keys (/api/auth/jwks), and the
    // discovery documents MCP clients look for under /.well-known/.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    // The pages the OAuth flow sends people to.
    if (pathname === "/sign-in" && request.method === "GET") return signInPage();
    if (pathname === "/consent" && request.method === "GET") return consentPage();
    return new Response("Not found. The MCP endpoint is /mcp.", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
