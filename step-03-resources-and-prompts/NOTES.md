Live MCP URL: https://learn-mcp-step-03.alihaider-mcp.workers.dev/mcp

# Step 03 notes: Resources and prompts

The step 2 notes server now offers its notes in all three MCP ways:

- **Tools** (the model picks): `create_note`, `list_notes`, `get_note`, `delete_note`, unchanged from step 2.
- **Resources** (the app or user picks): every note is a resource at `note://{id}`. `resources/list` lists them by title, and `resources/read` returns a note as Markdown. After a note is created or deleted, the server sends `notifications/resources/list_changed` to clients listening on the same running copy of the Worker.
- **Prompt** (the user picks): `summarize_notes`, with an optional `tag` (one of the categories `general`, `customer`, `order`, `todo`). It returns one user message that tells the model to find the notes with `list_notes`, read them with `get_note` or their `note://{id}` resource, and write a short summary with open to-dos first. The prompt reads no notes itself.

The notes are in their own KV namespace, `learn-mcp-step-03-notes`, so step 2's notes are untouched.

Deployed 2026-12-07 as its own Worker, `learn-mcp-step-03` (version `0d7f6cd0`), so steps 1 and 2 stay live while they are graded.

**How ChatGPT shows resources and prompts today:** it doesn't. ChatGPT uses only an MCP server's tools, so there is no menu to attach a `note://` resource or pick `summarize_notes`. The notes still work there through the tools (asking "summarize my todo notes" makes it call `list_notes` and `get_note`). claude.ai doesn't show resources or prompts for custom connectors either (its + menu only turns the connector on or off), so both apps use the tools (claude.png, chatgpt.png), and the resource and the prompt are shown in the MCP Inspector (inspector-resource.png, inspector-prompt.png).

## Why MCP prompts are rarely used today

- **Someone has to pick them by hand.** A prompt only runs when the user finds it in the app's menu (often a `/` slash menu) and chooses it. Most people just type what they want, and the model can already reach the tools, so the prompt is easy to forget.
- **Clients show them differently, or not at all.** Each app decides whether and how to show a server's prompts. Some put them in a menu, some ignore them, so a server can't count on its prompt being seen.
- **They are a fixed message, not know-how.** A prompt drops one block of text into the chat at the moment it's picked. It can't decide on its own when it's useful, and the whole text lands in the context even if most of it isn't needed.
- **Skills now do the job better.** MCP's maintainers say prompts have mostly fallen out of use, and servers now ship reusable procedures as skills (step 10). Prompts are still in the spec and not deprecated, so this step keeps just one small one.

## How a skill served over MCP (step 10) differs

| | MCP prompt | Skill over MCP |
| --- | --- | --- |
| **Who picks it** | The **user**, from the app's menu. | The **model**, when a task matches the skill's description (the client may ask the user to approve the skill first). |
| **When it loads** | All at once, the moment the user picks it: the whole message goes into the chat. | In steps (progressive disclosure): only the short name and description up front, and the full instructions and files only when a task needs them. |
| **What it holds** | One message template with text arguments. | Instructions plus optional files (examples, references), read through `resources/read`. |

**Why a skill works better across clients:** it doesn't depend on a menu that each app draws differently. It travels with the server, and the model decides when to load it, so the same skill can work in any client that supports the extension, without the user knowing it exists. Because only the short description sits in the context until it's needed, many skills can be offered without crowding the model's context. And when the procedure changes, I update it once on the server, and every client gets the new version. Client support is still rolling out (Skills over MCP is a beta extension), which is why step 10 also keeps the rules that must always hold in the tool descriptions.

## Tool, resource or prompt?

A quick test for each feature: **who should decide to use it?** If the model decides, it's a tool. If the app or the user chooses data to bring into the chat, it's a resource. If the user starts a ready-made task, it's a prompt.

| Feature | Primitive | Why |
| --- | --- | --- |
| `create_note` | Tool | It changes data (saves a new note). Resources and prompts can't change anything, so anything with a side effect must be a tool. |
| `delete_note` | Tool | It changes data, permanently. As a tool it carries `destructiveHint: true`, so the app asks before running it. |
| `list_notes` | Tool | The model needs to find notes by itself, with inputs it chooses (category, limit, cursor). Inputs chosen by the model fit a tool. |
| `get_note` | Tool | The model often needs a note's full text in the middle of a task, and only a tool lets it fetch that on its own. |
| `note://{id}` | Resource (template) | It's read-only data with a fixed address that the user picks to attach, like a file. One template covers every note. |
| `resources/list` of notes | Resource | It lets the app show a "pick a note" list. It's driven by the app, not the model. |
| List-changed notification | Notification (not a primitive) | It only tells listening clients "the note list changed, ask again". It's a hint about the resources, not something anyone calls. |
| `summarize_notes` | Prompt | It's a task people repeat ("summarize my notes"), started on purpose by the user from a menu. It only writes the request, and the tools do the work. |

**Why the same data is both a tool and a resource.** `list_notes`/`get_note` and the `note://` resources overlap on purpose, because they answer to different people. The resource is for the user who wants to attach a specific note. The tools are for the model when it needs a note during a task. Not every client lets the model read resources by itself, and some don't show resources at all, so removing the tools would break the server there.

### Suggested moves

- **Nothing needs to move now.** Every feature matches who should control it.
- **`summarize_notes` → a skill in step 10.** Its steps (list, read, summarize with to-dos first) are a procedure, which is what skills are for. As a skill, the model can use it whenever someone asks for a summary, not only when the user finds the prompt in a menu.
- **Keep `list_notes` and `get_note` as tools**, even though resources now cover the same notes. Making them resource-only would leave the model unable to find notes in clients that don't let it read resources.
- **Later, if notes can be edited:** add `notifications/resources/updated` for the changed `note://{id}`, so an attached note can refresh. Today notes are only created or deleted, so the list-changed notification is enough.

## Practice

Practice: 1D, 2A, 3B, 4C, 5C, 6A, 7B, 8C, 9D, 10B (9/10; missed 5)

## Reflection

- **What I learned:** How to publish my notes as MCP resources at `note://{id}`, and how tools, resources and prompts differ in who controls them (the model, the app or user, and the user).
- **What was hard and how I got past it:** These concepts were completely new to me, so they were hard at first. Reading the MCP docs on resources and prompts, and asking Claude about everything I didn't understand, helped me get through it.
- **What I'll learn next on my own:** I'll reread the book's lessons 17.1, 17.2, Field guide F8 and 20.11 (skills) to strengthen my understanding of resources and prompts.