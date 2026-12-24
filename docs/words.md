# Words people read

The words for screens, buttons, dialogs, the installer, settings descriptions, messages, errors
and docs. Approved by the owner on 2026-12-23 (#951). Code, tool parameters and stored names keep
their own names; a prompt changes only together with its eval ([model-prompts.md](model-prompts.md)).

| Word | Means | Example | Not |
|---|---|---|---|
| type | What a node is: task, person, project | "Add a type" | kind |
| node | One thing in the vault | "New node", "3 nodes changed" | note, entity |
| your notes | Everything you've written, taken together | "Written from your notes" | your nodes |
| text | What is written in a node | "This node's text changed" | body, content |
| layout | Table, kanban, list or calendar | "Layout: Table" | kind |
| category | What sort of memory it is | "Any category" | kind of memory |
| field type, file type, wiki type, page type | The other uses of "type", always with the first word | "Change the field type…" | kind |

"Note" stays in three places:

1. Names people already use: a daily note, a meeting note, the `note` type, the `Notes/` folder,
   the settings notes.
2. Obsidian's own terms in the plugin, such as "the active note".
3. The installer, whose readers have not met the word "node" yet.

## How to write a line

- **Lead with the plain name of the thing**, as a label would: "Node types and their fields", not
  "What kinds of note there are, and what each holds".
- **Add a sentence only when the name isn't enough**, and don't explain what the reader can see.
- **Name the thing.** No "it", "each", "that" or "the rest" unless the word it stands for is right there.
- **Use the plain verb.** A type *has* fields; it doesn't "hold" them. A question is *answered*, not "settled".
- **Give one example** when a word is new.
- Being understood on the first read comes before being short.

`npm run lint:words` (part of `npm test`) stops "kind" coming back for a node's type. It reads the
text in the source, not code or comments. `scripts/check-words.mjs` lists the files where the
word means something else.
