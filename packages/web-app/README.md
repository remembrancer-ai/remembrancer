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
| Nodes | The vault's folders, what was edited last, and one node to write in: formatted or plain Markdown, `[[` for links, `#` to give a line a type and make it a node, `/` for blocks, images by paste or drop, its fields, links, memories and history beside it |
| Explore | Any set of nodes as a table, kanban, list or calendar, with its query, and one node beside it to read and change |
| Boards | Saved views in tabs, the same boards the Obsidian plugin shows |
| Chat | The plugin's chat with a list of its conversations. Changes to the vault and paid Curator work wait for a yes, call by call, unless you allow them. A change to many nodes, a merge or a deletion says how far it would go |
| Wikis | Every project wiki, topic wiki and dossier: its pages, builds, standing corrections and page requests, and rebuilding with a preview |
| Memory | Facts with dates: search by meaning, who each is about, what it replaced, what you said that a newer source disagrees with, one check that tidies them for free, and runs that collect more. What you do here is your word: no check changes it |
| Schema | Types and the fields they share: choices, defaults, adding a field and putting right the values that don't fit it in one step, what one type changes for itself and setting it back to the shared field, renaming a field or changing its type, with a preview, merging a field into another one, removing a leftover field from its nodes, deleting a field with or without its values, figures from linked nodes |
| Organize | Tools to tidy the vault (nodes with no type, copies, missing nodes, dates, filing), each with a preview and an undo |
| Activity | Every change, who made it, and its undo, one or several at a time; what was read from and written to files; the Curator's runs and journal; health checks |
| Usage | What models cost over the days you pick: one total with a bar for each day, what is billed and what is estimated, the split by purpose, model, day or chat, and a download |
| Settings | Models, their prices and which job runs on which; what runs by itself; the vault map; every other setting, each with what it does |
| Search | Nodes by words or meaning, the text read from files and recordings, and the web |

The button beside the name Remembrancer collapses the sidebar to its icons, with a colored dot for each service at the
bottom. It then opens over the page while the mouse rests on it, and closes when you pick a page or move away; on a
touch screen, tap the bookmark at the top. This browser remembers the choice. A phone has its menu instead.

## Keyboard

Ctrl+P (⌘P on a Mac) lists everything the app can do from where you are, with its shortcut: type part of a
name and press Enter. `?` shows every shortcut, outside a text box. On a phone, both are in the menu beside the name
Remembrancer.

The shortcuts are Obsidian's wherever a browser allows. A browser keeps Ctrl+N, Ctrl+T, Ctrl+W, Ctrl+Shift+T and
Ctrl+Tab for its own tabs and windows, so in a browser tab they are Alt with a letter: Alt+N for a new node, Alt+T for
a new tab, Alt+W to close one. In a window of its own (in Chrome: ⋮ → Cast, save, and share → Install page as app) the
app gets Obsidian's as well.

The arrows go through lists and tables: Down goes from a page, or from its search box, to the first row. Enter opens
the node, or in any other cell of a table changes the value. Space ticks a task or selects a table's row, Shift with
an arrow moves a kanban card to the next column, and Escape closes the panel beside a list.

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
- **Links to nodes** are chips (`src/lib/chips.ts`, drawn by `@vault/viz-ui`): in chat, views, a
  node's fields and the reading view. One source for the whole app asks the Engine which nodes
  the links on screen name (`query-nodes` with `links`), again after every change and every 30
  seconds. A tick or a menu choice goes through `update-node` with the version and content hash just
  read, and leaves alone a value that changed since the chip was drawn. A task's menu sets its status and
  priority; another type's sets the fields that take a click or two, by `@vault/client-core/fields`,
  and "Edit fields…" opens them all. A wiki page's only opens it. The linked nodes
  beside a node (`src/note/links.tsx`) are chips too, by id, in groups by type (`@vault/client-core/related`): each
  node once, with an arrow for the way the link goes.
  In the editor (`src/note/editor-chips.tsx`) a link is its chip unless the cursor is in it; the text
  itself is never changed by it, and a save of text alone reads no chip again.
- **A type on a line** (`src/note/type-line.ts`, `src/note/give-type.tsx`): `#` offers the vault's types. Picking one
  opens the node form (`@vault/client-core/form`) with the line as the title and the bullets under it as the text.
  Saving makes the node with `create-node`, then puts a link where the line was; before that nothing changes. A line
  that is only a link gives the type to that node. Undo puts the text back first, and keeps the node when it can't.
- **Links filled in from the open node** (`src/note/guesses.ts`, with the rule in `@vault/client-core/form`): a new node gets
  the node on screen in each field that links to its type, else what that node links to in the same field when it is one
  node. "New node" and the form `#` opens show what is filled in, to change or clear. A field with a default keeps it, and
  one that links to the node's own type stays empty. Beside a node, an empty field only lists the likely node first.
- **Other names in links** (`src/note/find.ts`): `[[` also finds a node by its `aliases`, with an arrow to the node it is a name of.
  Picking one writes `[[Node|other name]]`, as Obsidian does, since a link to the other name alone leads nowhere.
  "Find a node" (Ctrl+O) finds by them too, each node once.
- **Headings in links** (`src/note/editor.tsx`, `src/note/outline.ts`): `[[Node#` lists that node's headings and `[[#` those of
  the text itself; `#` while a name is chosen in the menu takes the name first. What is written is what Obsidian writes. A link that
  names a heading opens its node there (`src/note/to-heading.ts`), and says so when the heading is gone.
- **Pasting** (`src/note/paste.ts`): what is copied from a page comes as Markdown, by Turndown, the converter Obsidian uses, with
  rules of our own; it is fitted to the item, quote or line it lands in. An address over words makes a link of them. In code and in
  the Markdown view all is pasted as text, and Ctrl+Shift+V does so anywhere. Copied cells come with a picture of them: the text wins.
- **Marks** (`src/note/marks.ts`): what makes text bold, a heading, a quote or a link is hidden except where the
  cursor is, and a list's `-` is drawn as a dot. A link without its marks opens on a click. The Markdown view shows
  the text as it is in the file.
- **Folding** (`src/note/folds.ts`): a list item hides what is under it, a heading its section; the text is
  never changed by it. What is typed or deleted in hidden text shows it, a moved item (`src/note/lists.ts`)
  takes its folds along, and a change from elsewhere leaves them. They last while the page is open.
- **Lists** work as in Obsidian with the Outliner plugin. The keys are in `src/note/lists.ts`, which reads a list
  from the Markdown itself and makes no change that would put another item under another parent. The rest is in
  `src/note/outliner.ts`: the cursor stays off bullets, numbers, boxes and indents, a selection from one item into
  another takes them whole, and an item is dragged by its bullet with all that is under it. An empty item or line
  has a mark without width where its text will start (`cm-start`), or the cursor would stand at the bullet. The
  Markdown view has only Tab, Alt with an arrow, and Enter on an empty item.
- **Shortcuts** are one table, `src/lib/shortcuts.ts`: the key handler, the command list and the page of shortcuts
  all read it, and a test fails when one would take a key of the editor's that it shouldn't. **Commands**
  (`src/lib/commands.ts`) are what the page on screen offers: a component calls `useCommands`, and the buttons at the
  top of every page are in the list by themselves (`src/ui/head.tsx`). A key runs only what is offered now, and nothing
  under an open dialog. Text opened by key or by name gets the cursor (`src/lib/cursor.ts`), where it was last.
- **The arrows in lists** move the browser's focus (`src/lib/moves.ts`, over the shared views' own `arrow-keys.ts`). The
  rows are found by class name, so a new list needs one of those listed in `moves.ts`, and `data-list` on the part of
  the page that Down should enter with nothing focused.
- **Images** (`src/note/drawn.tsx`) are drawn in the text, and while the cursor is in one its text shows with the picture
  below. `|300` or `|300x200` sets an image's size, in the reading view too. An image of another site is never fetched.
- **Tables and callouts** (`src/note/blocks.tsx`) are drawn by the reading view's own renderer (`VaultMarkdown` in
  `@vault/chat-ui`) and show as text while the cursor is in them, or a search has found something there. A click puts the
  cursor where it was pressed. A callout has the color and icon of its type (`callout-looks.ts` there), and one written with
  `-` or `+` folds by its title. In a list or a quote both stay text.
- **Code** (`src/note/code.ts`) stays text to write in, as a block in its colors. Its fences show while the cursor is in it;
  else its first line has the language and a button that copies the code. The languages are in `src/note/languages.ts`, each
  loaded when a text first has it. The reading view and chat draw code the same way (`src/note/code-block.tsx`).
- **Diagrams** (`src/note/diagram.tsx`, `src/note/mermaid.ts`): a `mermaid` block is drawn by Mermaid in the app's own colors,
  in the text, the reading view and chat. Mermaid is loaded when a text first has a diagram, and nothing in a diagram can run.
  The build leaves out its `elk` layout, whose license is EPL or GPL (`build.mjs`); every diagram uses `dagre`, as in Obsidian.
- **Embedded nodes** (`src/note/embed.tsx`, `src/note/part.ts`): `![[Node]]`, `![[Node#Heading]]` and `![[Node#^block]]` on a
  line of their own show the node, or that part of it, in the text and the reading view. A long one shows its start and a "Show
  all" button. An embed within a line, in a list in the editor, or of a node in itself is a link. A part also gets the
  addresses of links written `[page][1]` that stand elsewhere in its node.
- **Comments** (`%% … %%` and `<!-- … -->`, `src/note/comments.ts`) keep their text in the editor: no image, table, callout,
  diagram or embedded node in one is drawn. Where they are is decided by the reading view's own rules (`commentsIn` in
  `@vault/chat-ui`), which hide them.
- **`==Highlights==`** follow one rule in the editor (`src/note/highlight.ts`) and the reading view: like `**`, the marks stand
  right against the words, so `a == b` is only text.
- **A change from elsewhere** is put in the editor line by line (`differences` in `src/note/commands.ts`), so the
  cursor and folds between two changes stay, and it is not in the editor's undo.
- **Settings** are drawn from their descriptors in `@vault/settings-registry`, and what runs by itself
  from the Engine's `features`: a new setting needs nothing here.
- **The vault's own names.** Types, fields and statuses come from the vault map
  (`useVault().map`), never from a literal.
- **Looks.** The tokens are `@vault/viz-ui/tokens.css`, shared with the MCP Apps. Classes of
  the app's own start with `wa-`; views, chat and dialogs come from the shared packages.
- **Columns** (`.wa-split` in `src/styles/app.css`) scroll by themselves in a wide window. Below 1100 pixels they wrap
  and the whole page scrolls, so nothing in them may keep the mouse wheel to itself there.
- **Pages** are listed once, in `src/pages/index.ts`, and each is its own bundle.

## Work on it

```bash
npm run build -w @vault/web-app     # typecheck and build dist/
npm run dev -w @vault/web-app       # rebuild on every change; reload the page to see it
npm test -w @vault/web-app
```

The Engine reads `dist/` from this checkout, so a rebuild shows on the next page load. Run a
second Engine on a copy of `examples/sample-vault` to try it without your own notes.
