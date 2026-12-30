# @vault/client-core

What a full client of the Engine needs besides its screens. The Obsidian plugin and the
[web app](../web-app/README.md) both use it, so a rule about talking to the Engine is written
once.

- `connectEngine` drives MCP Streamable HTTP one request at a time over a `post` the host
  supplies: Obsidian's `requestUrl`, or `fetch`. A failure below MCP is an
  `EngineTransportError` with the HTTP status and what the server said.
- `unwrapEnvelope` reads the Engine's `{ ok, data, warnings }` answer.
- `readVaultMap` and `vaultMapFrom` read the vault's own names for types, fields and statuses
  (`Settings/Vault.md`), the settings folder and the time zone from `get-settings`.
- `makeStreamingRelayFetch` sends a model call through the Engine's streaming relay.
- `@vault/client-core/boards` is the Boards pane: its tabs, its composer and the pipeline behind
  "Describe a view…". A host passes `chooseBoard` and `notify`, imports `boards.css`, and
  supplies the tokens.
- `@vault/client-core/chat` is the chat pane and `openChatSession`, everything behind it: the
  model's tools, the turn each message runs, stored conversations, titles and the spend ledger.
  A host gives it a connection, a way to make a model, and its name. `withPermissions` checks the
  owner's leave inside each tool call.
- `@vault/client-core/models` words what a provider's model list and a price refresh say, and reads a
  typed price.
- `@vault/client-core/curator` reads and starts the Curator's work for `@vault/viz-ui`'s wiki panel
  and dialogs: builds, single pages, new wikis, dossiers, pausing.
- `@vault/client-core/fields` reads the vault's types and their fields, says which fields of a node may
  be edited (`editableFields`) and which control each gets (`noteFormModel`, `quickControls` for a
  menu), and compares field values. The chips' menus of both clients go by it.
- `@vault/client-core/form` is the form a node is made and edited with, worked out from its type's fields,
  and how a line of a text is read as a new node: its title, and what moves into its text. Its styles are
  `form.css`.
- `@vault/client-core/lines` reads the lists of a Markdown text from its syntax tree (`ListReader`), the line
  that is given a type with what is under it (`readTyped`), and what the menu of types offers (`typeMenu`), so
  both editors take the same lines along.
- `@vault/client-core/related` orders the notes related to one: grouped by type, and tasks by what is
  left to do.
- `@vault/client-core/merge` is the merge dialog: what `merge-nodes` would do, a choice for each
  field that differs, the merge and its undo. A host says how it knows each note's id.

It is host-agnostic: no Obsidian, and no import of a deployable surface
(`npm run lint:deps`). A single view belongs in `@vault/viz-ui`; a
message, a composer or a prompt in `@vault/chat-ui` and `@vault/chat-core`.

```bash
npm run build -w @vault/client-core
npm test -w @vault/client-core
```
