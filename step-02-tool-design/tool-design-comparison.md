# Tool design: a bad `delete_note` vs the good one

The bad version is in [`src/bad-note-tool.ts`](src/bad-note-tool.ts). It is **not** registered on the server, so it is never deployed. The good version is `delete_note` in [`src/index.ts`](src/index.ts).

## Side by side

|  | Bad: `note` | Good: `delete_note` |
|---|---|---|
| Name | `note` | `delete_note` |
| Title | none | "Delete a note" |
| Description | none | Permanently deletes one note by id. Use it only when the user clearly asks to delete or remove a specific note. If you don't have the id, call `list_notes` first. |
| Input | `id: string`, `mode?: string` | `id`: must be a UUID, with a message that says how to find one |
| What it does | Reads **or** deletes, depending on `mode` | Only deletes |
| Annotations | none | `destructiveHint: true`, `readOnlyHint: false`, `idempotentHint: true`, `openWorldHint: false` |
| Result | `"ok"`, or the raw stored JSON | One sentence for people, plus `{ deleted: { id, title } }` as structured data |
| Missing note | Throws `"not found"` | `isError` with "It may have been deleted. Call list_notes…" |

## Why the good version gets called correctly more often

1. **The name is a search key.** Some clients, claude.ai among them, don't show the model every tool. They search the tool names and descriptions for the user's words and show only the matches. "Delete my note about Acme" matches `delete_note`. It doesn't match `note` with no description, so the bad tool may never be offered at all.
2. **The description is the only manual the model reads.** It says what the tool does, when to use it ("only when the user clearly asks"), and what to do first if the id is missing (`list_notes`). With no description, the model guesses from the name and the parameter names.
3. **A tight schema stops bad calls before they run.** `id` must be a UUID, so the model can't pass a title like `"Acme"` and hope. When it gets the id wrong, the error tells it how to fix the call. The bad tool takes any string, fails at run time, and explains nothing.
4. **One tool, one job.** In the bad tool, `mode` is free text: `"del"` deletes, and anything else reads. If the model guesses `"delete"`, nothing is deleted and the user is told nothing. If it guesses `"del"` when the user only asked to *see* a note, the note is gone. With separate `get_note` and `delete_note`, the model's choice of tool *is* the choice of action. The Anthropic Directory rejects tools that mix reads and writes like this.
5. **Annotations let the app protect the user.** `destructiveHint: true` tells Claude and ChatGPT that this call can't be undone, so they can ask the user to confirm first. The bad tool sends no hints, so the app has to treat it as an unknown risk: it may confirm every call (annoying) or never warn (dangerous).
6. **Errors the model can act on.** "No note has the id X. It may have been deleted. Call list_notes…" gives the model a next step. A thrown `"not found"` is a dead end, and the model may retry the same call or give up.
7. **Results the model can use next.** `"ok"` doesn't say *what* was deleted. The good version names the note and returns its id and title as data, so the model can tell the user exactly what happened.

## What I'll check in any tool

- The name uses the words my users would say.
- The description says what it does, when to use it, and what to use instead.
- Every input is as strict as it can be (UUIDs, enums, min and max), and each has a `.describe()`.
- One tool reads **or** writes, never both.
- `title`, `readOnlyHint` and `destructiveHint` are set.
- Errors return `isError` with a next step. Nothing throws.
- Results return a short sentence and structured data with the ids the model will need next.
