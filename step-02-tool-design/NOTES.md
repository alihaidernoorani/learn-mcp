Live MCP URL: https://learn-mcp-step-02.alihaider-mcp.workers.dev/mcp

# Step 02 notes: Tool design

Stockroom's server now has a small notes toolset in place of the step 1 demo tools (`greet` and `get_time`):

- `create_note`: saves a new note with a `title`, a `body` and a `category` (`general`, `customer`, `order` or `todo`).
- `list_notes`: lists notes (id, title, category, created time), optionally filtered by category, with paging.
- `get_note`: reads one note in full by its id.
- `delete_note`: permanently deletes one note by its id.

The notes are stored in **Workers KV**, in the namespace `learn-mcp-step-02-notes`, bound to the Worker as `NOTES`. Each note is saved under the key `note:<id>`, and its title, category and date are also kept in the key's metadata so `list_notes` can list notes without opening each one.

**Why not keep the notes in memory:** Cloudflare runs many copies of the Worker, in different places, and can restart any of them at any time. A note kept in a variable would live in one copy only, so the next request could reach a copy that never saw it, or the note would vanish on a restart. Every copy reads the same KV namespace. KV is eventually consistent (a change can take up to a minute to show in other regions), which is fine for notes.

## Tool design choices

- **Names and descriptions:** each name says what the tool does, in the words a user would use. Each description says what the tool does, when to use it, and what to use instead (for example, `get_note` says to call `list_notes` first if you don't have the id).
- **Tight input schemas:** ids must be UUIDs, `title` is 1 to 100 characters, `body` 1 to 5,000, `category` is an enum, and `limit` is 1 to 50. Every field has a `.describe()`.
- **Annotations:** `list_notes` and `get_note` are `readOnlyHint: true`. `delete_note` is `destructiveHint: true`, so the app asks before deleting. All four are `openWorldHint: false` because they only touch my own KV.
- **Two copies of every result:** typed data in `structuredContent` (with an `outputSchema`), and a text summary in `content`. The text carries everything the model needs next: ids, and a note's full body.
- **Recoverable errors:** nothing throws. Bad input, a missing note, a bad cursor or a storage failure each return `isError: true` with one sentence saying what to do next (for example, "Call list_notes to see the notes that exist").
- **Bad vs good:** `src/bad-note-tool.ts` is a deliberately bad version of `delete_note` (not registered on the server). [tool-design-comparison.md](tool-design-comparison.md) explains why the good version is called correctly more often.

## Run locally

Run these from inside `step-02-tool-design`:

```powershell
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`. Locally, `wrangler dev` uses a local copy of KV, so it never touches the real notes. To try it in the MCP Inspector, run `npx @modelcontextprotocol/inspector` in a second terminal, choose **Streamable HTTP**, enter `http://localhost:8787/mcp` and click **Connect**.

## Test

```powershell
npm run typecheck
npm test
```

- `typecheck` creates the Worker types (`wrangler types`, which adds `NOTES: KVNamespace`) and checks all the TypeScript.
- `npm test` runs 6 tests in the real Workers runtime with a local KV: 20 notes created at once and read back, deleting, schema errors, the annotations and output schemas, useful error messages, and a storage failure turned into a retryable error.
- The 20-note test has a 30-second time limit, because on my PC it takes about 7 seconds (the first test also starts the local runtime), which is over Vitest's 5-second default.

## Deploy

Create the KV namespace once, then put its id in `wrangler.jsonc` with the binding name `NOTES` (the code reads `env.NOTES`, so the binding name Wrangler suggests must be changed):

```powershell
npx wrangler kv namespace create learn-mcp-step-02-notes
npm run deploy
```

It deploys as its own Worker, `learn-mcp-step-02`, so my step 1 server keeps working while it is graded.

## Connect to clients

- **Claude:** Customize → Connectors → + Add → Add custom connector. Paste the `/mcp` URL and choose **No sign-in**. In a chat, switch it on with **+** → Connectors.
- **ChatGPT:** chatgpt.com/plugins → + → Add custom MCP server. Paste the `/mcp` URL and choose **No authentication**. In a chat, type `@` and pick the plugin.

## Tool-selection test

Five prompts, worded the way a user would, without naming a tool:

| # | Prompt | Expected tool | Claude | ChatGPT |
|---|---|---|---|---|
| 1 | Jot this down for me: call Acme on Monday about the late shipment for order 1042. File it under orders. | `create_note` (order) | ✓ | ✓ |
| 2 | What notes have I saved so far? | `list_notes` | ✓ | ✓ |
| 3 | Open the Acme one and show me everything it says. | `list_notes` → `get_note` | ✓ | ✓ |
| 4 | Show me only my to-do notes. | `list_notes` (todo) | ✓ | ✓ |
| 5 | I've called Acme now, so get rid of that note. | `delete_note` (asks to confirm) | ✓ | ✓ |

Every tool was picked, so no name or description needed new words. Screenshots: `claude.png` to `claude-5.png` (one per prompt) and `chatgpt.png` to `chatgpt-4.png`.

**What went wrong and what I fixed:** on the first Claude run, prompt 3 failed. Claude said it couldn't open the note because it had no id. The tools returned the ids only in `structuredContent`, and Claude only showed the model the short text summary ("Created note…", "1 note"). ChatGPT read the structured data, so it worked there. I put the ids (and the full body for `get_note`) into the text summaries too, added tests that check for them, redeployed, and the retest passed. Lesson: the text part of a tool result must carry everything the model needs next, because not every app reads `structuredContent`.

## Practice

Practice: 1B, 2A, 3C, 4D, 5A, 6B, 7C, 8A, 9C, 10D (9/10; missed 7)

## Reflection

- What I learned: How much good tool design matters. Clear names, descriptions and tight input schemas help the model pick the right tool, and annotations such as `readOnlyHint` and `destructiveHint` tell the app which tools are safe and which need my confirmation.
- What was hard and how I got past it: Tool design and annotations were completely new to me. I worked through them one piece at a time while building and testing the notes tools, which helped me understand how each part fits together.
- What I will learn next on my own: I want to go deeper into tool design and annotations, and apply what I learned here in the next steps.
