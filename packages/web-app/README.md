# Remembrancer web app

A full client for the browser. The Engine serves it at `/app/`; there is no service of its own
to run.

Open `http://localhost:3334/app/` on the computer the Engine runs on, and sign in with the
owner password (`OAUTH_OWNER_PASSWORD`). To open it from anywhere else, see
[The web app](../engine/README.md#the-web-app) in the Engine's README: nothing outside the
computer reaches it until you name an address.

## Pages

| Page | What it is for |
| --- | --- |
| Home | Tasks due, what needs you, and recent changes (with undo) |
| Nodes | The vault's folders, what was edited last, and one node to write in: formatted or plain Markdown, `[[` for links, `/` for blocks, images by paste or drop, its fields, links, memories and history beside it |
| Explore | Any set of nodes as a table, kanban, list or calendar, with its query, and one node beside it to read and change |
| Boards | Saved views in tabs, the same boards the Obsidian plugin shows |
| Chat | The plugin's chat with a list of its conversations. Changes to the vault and paid Curator work wait for a yes, call by call, unless you allow them |
| Wikis | Every project wiki, topic wiki and dossier: its pages, builds, standing corrections and page requests, and rebuilding with a preview |
| Memory | Facts with dates: search by meaning, who each is about, what it replaced, what you said that a newer source disagrees with, one check that tidies them for free, and runs that collect more. What you do here is your word: no check changes it |
| Schema | Types and the fields they share: choices, defaults, what one type changes for itself, renaming a field or changing its type, with a preview, figures from linked nodes |
| Organize | Tools to tidy the vault (nodes with no type, copies, missing nodes, dates, filing), each with a preview and an undo |
| Activity | Every change with its undo, one or several at a time; what was read from and written to files; the Curator's runs and journal; health checks |
| Usage | What models cost over the days you pick: one total with a bar for each day, what is billed and what is estimated, the split by purpose, model, day or chat, and a download |
| Settings | Models, their prices and which job runs on which; what runs by itself; the vault map; every other setting, each with what it does |
| Search | Nodes by words or meaning, the text read from files and recordings, and the web |

## How it is built

- **It is an MCP client.** Every read and write is an Engine or Curator tool that any MCP
  client can call. It never reads the database or writes a file, and gets nothing an AI
  caller doesn't have.
- **One origin.** The page talks only to `/app/api` on the Engine (`src/lib/http.ts`), which
  signs it in and passes Curator and model calls on. No token or provider key reaches the
  browser.
- **Reads** go through `useTool` (`src/lib/data.ts`): the last answer shows at once, then it is
  read again. A write calls `wrote` (`src/lib/toasts.ts`), which offers Undo when the tool
  returned an operation id and has everything on screen read again. A call whose answer was
  lost is never repeated.
- **Chat runs in the page**, on the shared pane (`@vault/client-core/chat`). Model calls go through
  the Engine's relay, which adds the provider key. `src/lib/chat.ts` holds what the model may do.
- **Paid Curator runs** (`src/runs/`) all go the same way: a free count, a sample, then a start
  with a limit in dollars, and an undo for the whole run.
- **Text saves itself** (`src/note/draft.ts`), a moment after typing stops, over the version it was
  typed on. The Engine groups one sitting's saves into one undo entry (`edit_session_id`). A
  change made elsewhere shows at once when nothing here is unsaved; under unsaved text, saving
  stops until the owner picks a version.
- **Settings** are drawn from their descriptors in `@vault/settings-registry`, and what runs by itself
  from the Engine's `features`: a new setting needs nothing here.
- **The vault's own names.** Types, fields and statuses come from the vault map
  (`useVault().map`), never from a literal.
- **Looks.** The tokens are `@vault/viz-ui/tokens.css`, shared with the MCP Apps. Classes of
  the app's own start with `wa-`; views, chat and dialogs come from the shared packages.
- **Pages** are listed once, in `src/pages/index.ts`, and each is its own bundle.

## Work on it

```bash
npm run build -w @vault/web-app     # typecheck and build dist/
npm run dev -w @vault/web-app       # rebuild on every change; reload the page to see it
npm test -w @vault/web-app
```

The Engine reads `dist/` from this checkout, so a rebuild shows on the next page load. Run a
second Engine on a copy of `examples/sample-vault` to try it without your own notes.
