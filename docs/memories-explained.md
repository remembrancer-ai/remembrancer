# Memoranda: how memories work

A plain-language map of where memories come from, how the Engine keeps them, and who
reads them, with one real wiki build traced end to end. Written for #289 on
2026-11-01 against `main` at `7835df1b`. Gaps found along the way are filed as #297–#300.
Last checked against `main` at `2b58e3c9` on 2026-11-16.

## The short answer

- **What a wiki build is fed (since #297):** the owner's own memories (newest 50), plus
  up to 40 about its subject. Those are memories scoped to the project or topic node or
  its wiki home, then memories drawn from its evidence notes, then memories naming it
  (title, aliases, linked companies). A project build takes its evidence memories most
  specific first (#551): those from notes filed under the project, the project's own note
  first, then notes filed under the fewest projects, before the rest of the evidence
  memories, newest first. Before #297 every build got the same newest 50, whatever they were
  about; the trace below shows what that did.
- **Where they show up:** `## OWNER MEMORIES` and `## MEMORIES` blocks in the planner,
  adjudicator and home prompts, and in every sub-page prompt (project and topic).
- **Do they change what a page says?** Yes, as context. A memory changing doesn't trigger
  a rebuild or mark the wiki behind (it isn't part of `evidence_hash`, by decision); the next
  build sees it. With `projectHomeProvenanceEnabled` on (default off), each memory line is
  recorded in the home's and sub-pages' provenance.
- **Who else reads them:** the Obsidian chat and the web app's chat at every message, each
  message getting what it needs (see [What a question gets](#what-a-question-gets)); MCP callers
  that ask for them (`list-memories` with the `question`, or `include_memories` on `get-node` and
  `project-evidence`); and the conversation sweep, to skip what is already known.

## The flow

```mermaid
flowchart LR
  subgraph Sources
    chat["Chat (plugin)\ncreate-memory during a turn"]
    mcp["Any MCP client\ncreate-memory / update-memory"]
    note["Owner edits\nSettings/Memories.md"]
    synth["Wiki synthesis\nmemories[] in the home output"]
    sweep["Nightly memory sweep\nfacts from changed notes"]
    convo["Nightly conversation sweep\nfacts from settled chats"]
  end

  subgraph Engine["Engine: MemoryService.create"]
    dedup{"Nearest same-source\nmemory?"}
    consol["Consolidation model\nadd / noop / update / contradict"]
    store[("memories table\n+ vector + FTS")]
  end

  chat --> dedup
  mcp --> dedup
  note --> dedup
  synth --> dedup
  sweep --> dedup
  convo --> dedup
  dedup -- "very close (< 0.06)" --> reject["Rejected as duplicate"]
  dedup -- "far (> 0.35)" --> store
  dedup -- "in between" --> consol --> store

  check["Nightly check\neach memory beside its source\nand the newest notes"] --> store
  store --> projection["Settings/Memories.md\n(rewritten nightly)"]

  subgraph Readers
    wiki["Project wiki build\nincl. sub-pages"]
    topic["Topic wiki build\nincl. sub-pages"]
    chatctx["Chats, message by message\nlist-memories question"]
    mcpread["MCP reads\ninclude_memories, list-memories"]
    sweeps["Conversation sweep's\n'already known' list"]
  end

  store --> wiki
  store --> topic
  store --> chatctx
  store --> mcpread
  store --> sweeps
```

## Where memories come from

Every create goes through `MemoryService.create` in the Engine
(`packages/engine/src/memories/service.ts`), which requires evidence (a note, a
conversation, or a curation run) and deduplicates against live memories **from the same
source and scope** (a node-scoped memory is only compared with memories on the same node).

| Path | Triggered by | Model | Caps | Stamped with |
| --- | --- | --- | --- | --- |
| Chat (plugin) | The chat model calls `create-memory` in a turn | Chat model | — | source `chat` (by prompt instruction), evidence `conversation` ref `<id>#<message>` |
| Any MCP client | A `create-memory` / `update-memory` call (claude.ai, Claude Code) | Caller's | — | Whatever the caller sends (claude.ai's are `claude`), except that an OAuth-flow client may not create `curator` or `owner` memories (service tokens and local callers may). It may update, retire and purge them; what it writes is marked `changed_by` with the client (#532) |
| `Settings/Memories.md` | The owner adds a `new:` block or edits one; ingested on a file event or at boot | — | — | source `owner`, evidence = the Memories.md note |
| Wiki synthesis | Any project or topic build, if `memoryWriteEnabled` (default on); the home output may carry `memories[]` | The home model (no extra call) | `memoryWriteCap` 3 per build | source `curator`, scope = the wiki home, evidence `curation-run` |
| Memory sweep | Nightly, after wiki work, if `memorySweepEnabled` | `memorySweepModel` (else `model`) | 50 notes a night, 3 facts per note, and the day's 30 cents (with the check off, 10 facts per run) | source `curator`, scope `vault`, evidence = the note |
| Extraction run | The Curator's `extract-memories` tool, over notes a caller chooses (#659); shares the sweep's ledger and call | `memorySweepModel` (else `model`) | The run's own dollar limit, which also pays for the Engine's consolidation checks; 3 facts per note unless the run asks for up to 10 | source `curator`, scope `vault`, evidence = the note |
| Conversation sweep | Nightly, if `conversationSweepEnabled` (default off) | `conversationSweepModel` (else `model`) | 5 facts per run, 2 per conversation | source `curator`, scope `vault`, evidence `conversation` (bare id) |

**When the nightly check runs, saving asks no model.** Only a statement that is already there word for
word, or that the owner ruled out, is turned away. Everything else is saved at once, the reply names up
to three memories close to it, and the nightly check settles them with the notes in front of it: first
what a chat or a wiki build saved and what reads much like another memory, then the rest, newest first,
as far as the night's money goes. This holds where the check has run in the last three days. Elsewhere, and for a statement that carries the
owner's own words, consolidation runs as follows.

**Consolidation.** This is the path when the Engine has an embedder and a consolidation model
configured. Without an embedder it only rejects exact-text duplicates (with a
`MEMORY_DEDUP_DEGRADED` warning); without a consolidation model, near matches are just added.

When a new memory is close to an existing one of the same source and scope (cosine distance 0.06–0.35),
the Engine asks `memoryConsolidationModel` whether to:
- **add** it;
- **noop**: nothing is written, the existing row comes back. For a new memory that adds nothing
  worth keeping, also when it repeats an old one with less detail (#888): the old row keeps it;
- **update**: new row, old one expired as superseded. Only for a new memory that says everything
  the old one says, because only the new text is kept;
- **contradict**: new row, and the old one is ended, not retired (#903): it stays live, true
  until the new memory's date (`invalid_at`), linked to it by `superseded_by`, and every reader
  shows it as a past fact ("true until <day>"). Only when the old one is no longer true, not when
  both can be true at once. A wrong verdict then costs a label, not a lost fact.

The model sees each memory's source note: its title, its date and up to five projects it is
filed under (#412). It is told that memories from notes under different projects, accounts,
people or products usually state different facts, and to add when unsure. Since #607 a new
memory that repeats an old one and adds a detail counts as an update; add is for when keeping
only the new text would lose something the old one says.

If both memories come from dated notes and the new memory's note is the earlier one, an update
or contradict verdict adds the memory and keeps both. The memory sweep works newest note first,
so during a backfill the "new" memory is usually the older fact. A contradict verdict also keeps
both when the two notes have the same date, because nothing says which one is right. An update
on the same date stands, because it has to cover everything the old memory says. The date is the
note's `date` field, else the last date in its title. An old memory drawn from a chat (the
conversation sweep's) is dated by the day it was written, which is when the chat said it, so an
older note's fact does not replace it either. A new memory from a chat is never held back, so a
correction made in chat still replaces a note's memory.

**Its sources, in their own words** (memory plan step 3). A memory rests on one source, in its
`evidence_*` columns. `memory_sources` holds what more is known: a source's exact words
(`quote`), who said it (`said_by`), how settled it was (`standing`: settled, planned or view) and
what it covers (`reach`), and every further source that says the same.
- **A repeat adds its source** to the memory that already says it, when it is the same statement or
  the merge check judges it a noop, and changes nothing else about that memory. One refused only for
  being close (another amount, say) adds none, and neither do statements the owner ruled out. An update's new row keeps the old one's sources, and so does the memory
  kept of two repeats; a contradiction or a corrected text does not, since the old sources said
  something else.
- **It still goes with the source it rests on.** When that note is deleted, or no longer says it
  (`expire-memory` with `evidence-changed`), the memory is retired as before, whatever other
  sources it has.
- **Reads** by `evidence_node_ids` and `project_of` find a memory by any of its sources, and
  `get-memory` lists them, the one it rests on first. `evidence_node_id` finds only the memories
  that rest on that note, which is what a changed note is checked against.
- Memories from before this have the one source in their columns, which is what `get-memory` shows.

**The last day it holds** (`until` on `create-memory`): a source that says when something ends ("on
leave through January 9") gives that day, kept in `metadata.until` when it is not already past on
the day it was noted. It is not `invalid_at`: the fact still holds. A new text has its own, or none.

Closer than 0.06 is rejected as a duplicate; further than 0.35 is just added. Any failure
falls back to add. The model's `valid_at` is kept only when it parses as a date, and is
stored as a UTC ISO timestamp.

**Merge scores, a trial (#775).** With the Engine setting `memoryMergeScores` at `record` (default
`off`), a local cross-encoder (`bge-reranker-base`, run in the embedder's worker and downloaded
on first use) scores each pair the merge decision looks at, and the score is kept in
`memory_merge_scores` beside the decision, one for each candidate the consolidation model judged.
Where the nightly check runs, few saves reach that model, so few are scored. Nothing is decided by the
score. Scoring runs after
the decision returns, and a failure is logged and stops scoring for an hour. The point is to read
two weeks of real decisions against their scores and propose a threshold. Using the score is a
separate change. On production's merge history the cross-encoder separated duplicates from
distinct pairs at an AUC of 0.876, against 0.743 for the embedder's distance (numbers on #775).

A memory drawn from a dated note is dated by that note (#706): its `valid_at` is the note's
day, or the model's date when it gives one that is not later than the note's day. A note dated
ahead of today gives today. Chat memories keep the model's date or the time they were written.

**A time the source states (#773).** A fact often says when it began, ended or held ("left in
early 2018", "As of 2020"), and the note that mentions it can be years later. Owner's choices
(2026-12-06):

- **New memories:** both memory sweeps give that time with each fact (`true_since`, as the
  source words it: a year, a month or a day, with "early", "mid" or "late"). `create-memory`
  dates the memory by the first day of the period when the whole period lies before the note's
  date (or today): "early 2018" gives 2018-01-01. The wording is kept in `metadata.true_since`,
  and the day the memory would otherwise have had in `metadata.noted_on`. A period that reaches
  the note's date ("in 2026" from an August 2026 note) changes nothing. A time the Engine can't
  read (a season, "a while back") is ignored with a `TRUE_SINCE_UNREAD` warning.
- **Existing memories:** tidying up (`tidy-memories`, below) reads each live memory's own text. It
  takes the one time stated after "as of", "since", "until", "in" and similar words, under the same
  rule. A text naming several times or any other year is left alone ("from 2014 to 2018"), and so is
  a bare year followed by a noun ("in 2000 branches").
- **What pages show:** a dossier line shows the time as written and bare ("· early 2018 ·"), in
  every section. Such times often mark an end ("until early 2018"), so it never says "since"
  (owner, 2026-12-06, after a side agent pointed this out). Wiki and dossier prompts get "early
  2018 (as the source gives it), noted 2026-08-18". A memory dated only by its note shows
  "noted <day>". A past fact (#717) with a stated time shows it the same way, with when it
  stopped ("early 2018, until 2026-06-01"), and the time is never read as the start of a span.
- **Kept as dated:** a new version keeps its own stated time or none, never the old memory's.
- **Newest first is still the noted day:** lists, wikis, dossiers and chat keep their newest few
  by when the vault last heard each memory, so a long-standing fact is not pushed out (below).

A memory that reads almost like another is turned away as a repeat, unless it comes from the same note
or chat as it reads now: a corrected date reads almost like the old one, so the call decides.

A memory added because the call failed goes in line for the memory check, and the caller gets a
`MEMORY_CONSOLIDATION_FAILED` warning. Where the check is off, the Curator's memory sweep stops if the
warning says the Engine's key has hit its spend limit, and leaves the remaining notes for the next run.

The consolidation call is recorded against whoever asked for the memory, through
`create-memory`'s `usage` argument. The Curator passes its run, so the call counts in its
ledger and its daily cap. Chat passes its conversation. A caller that passes nothing leaves
the spend with the Engine. The Curator counts a noop as "already known", not as written.

**Ended facts (#903):** a memory whose fact was true and changed is ended rather than retired:
it stays live (`expired_at` empty) with `invalid_at` set to when it stopped being true, and
`superseded_by` names the memory that said so, when one did. Default reads return it, with its
`invalid_at`; `as_of` reads return it only before that time. Wiki builds label it "true until
<day>" and tell the model to write it as past, with what holds now where a memory replaced it
(`(now: "…")`, #908): the build reads that memory too, following it to the newest one when it was
itself replaced. Chat shows it "(true until <day>; past, not
current)" and ranks an ended preference or rule with the rest; dossiers put it with the past
facts, for History only. An ended rule is no longer a page's rule. An ended memory is never a
merge candidate, so a fact said again is added, not dropped as a repeat.
`expire-memory` `keep_readable: true` ends a memory (its `invalid_at` defaults to the superseding
memory's date, else now; a date in the future is refused, since every reader would show the fact
as past at once) and `reactivate: true` clears an end; each is kept in `memory_history`
(`ended`, `reactivated`). A new version of an ended memory's text (`update-memory`, or an edit in
the memory note) keeps its end. Retiring is for a memory that was never right or repeats another.
Memories retired as contradicted before #903 are given the same state by tidying up
(`tidy-memories`): each comes back live and ended, its end the `invalid_at` it had, else the
replacing memory's date (no later than the retirement), else the time it was retired, with
`superseded_by` kept as it was. An `invalid_at` equal to the retirement time is ignored: older
retirements stamped one, and it marks when a sweep ran, not when the fact changed. No end, here
or when a fact is ended at all, falls before the memory's own `valid_at`: a replacement drawn
from an older note would otherwise end a fact before a later note stated it.

**Changing without creating:**
- **The nightly check** (`memoryCheckEnabled`, on by default in a new install; memory plan step 4). An
  install from before it starts with it off, so that nobody's memories change, and nothing is spent at
  night, before they have looked at a preview (`check-memories`). A small model reads a
  memory beside its own source, the newest notes about the same thing, the nearest memories and what the
  owner has said, and answers whether it still stands. The Engine then does one of these:

  | Outcome | What happens |
  | --- | --- |
  | It stands | Nothing. It is checked again after 90 days, or 30 while chats still show it |
  | Its source says it differently | Reworded; its dates and sources stay |
  | A newer note changed part of it | Brought up to date; it takes that note's day, and the note becomes its main source |
  | It is over | Marked "until <date>", linked to what replaced it |
  | It repeats another memory | Retired; the other one takes its sources |
  | Its own source never said it | Retired, but only when the whole source was read |
  | The notes disagree | Marked open, with a question for the owner |

  A change the owner turns down, by leaving it out of a preview or by taking it back by its number, makes
  that memory their word as it reads (taking back a whole run does not).
  What the owner settled is never changed, only asked about, and neither is a memory they have shown in
  every chat (`always_show`): that one changes only by their word. Nothing newer changes a rule: only its
  own source or its own date can. No change is made without a passage that shows it.

  In line come first the memories that a new or edited note or a chat raised, then the ones never
  checked, starting with those chats have shown. The Curator's memory work stops at `memoryDailyBudgetCents` a
  day (30 cents). `check-memories` previews, runs and undoes the check by hand. The Curator's
  README has [the details](../packages/curator/README.md#the-memory-check).
- **What the owner hears about it** is in the morning's journal entry (the Curator's
  `src/journal/memories.ts`):
  - **What changed**, up to five lines: a memory a note of the last 14 days brought up to date or ended,
    as it is now, as it was, and the note. The newest notes come first, and one the owner has corrected or
    taken back since is not told as news.
  - **Questions for you**, up to three: open questions, each put to them once. First those where a newer
    note disagrees with something they said, then memories a chat showed in the last 30 days, then rules,
    preferences and corrections, then memories of the last 90 days; never two about the same person,
    company or project (your own company aside), and a disagreement between two memories only once. What
    the owner said is over is asked about when a newer source says it still holds. A question whose other
    source is gone, over or no longer says so is closed, and its memory checked again. An older one waits
    until a chat needs it, or under "Needs your answer" on the web app's Memory page. Any chat can record the answer.
  - Every other change in a folded list at the end, with how to take one or all of them back. What an
    erased memory said is not repeated.
- **An answer reaches further than its memory.** When the owner rules on a memory, up to five others
  close to it that they have not ruled on go in line for the check, which reads their word beside them.
- **With the check off** nothing compares or re-checks memories until someone runs `check-memories`; what is
  put in line waits. A new memory is then compared with the others as it is saved. The journal says so
  after the update, once a month from then on, and when the reason changes, with how many wait, and
  `curator-status` shows it under `memory_check`.
- **Node deletion:** expires memories scoped to or evidenced by the deleted note
  (`source-deleted`). The exception is `Settings/Memories.md`, a rendered view of the store:
  memories written or edited there record it as their evidence, but deleting it retires none
  of them.
- **`expire-memory`** calls.

**Cost** (from `usage-report`, read 2026-11-16; every call below went to OpenRouter):

| Purpose | October 2026 | 9–15 November 2026 |
| --- | --- | --- |
| Memory sweep | 124 calls, $0.32 | 145 calls, $0.39 |
| Reconcile (retired December 2026) | 104 calls, $0.04 | 152 calls, $0.14 |
| Conversation sweep | 1 call, $0.0007 | none |
| Engine consolidation | 142 calls, $0.28 (estimated) | 159 calls, $0.94 |

October's consolidation calls went to the Auto Router (`openrouter/auto`), which recorded no
charge, so their cost is the Engine's estimate from charged calls (#398). Since #298 the
calls are counted against whoever asked for the memory, so most of November's sit under the
Curator. 1–8 November held the one-off memory-backlog run and the consolidation replay: 1,769
memory-sweep calls ($5.65) and 2,586 consolidation calls ($11.19).

Wiki-synthesis memories ride on the home call and cost nothing extra.

## How the Engine keeps them

- **One row per version.** The `memories` table holds:
  - content and category;
  - `source` and scope (`vault`, or `node` + `node_id`);
  - evidence (kind, node, hash, ref);
  - bi-temporal fields (`valid_at` / `invalid_at` for the world, `created_at` /
    `expired_at` for the record);
  - `superseded_by` and `expire_reason`.

  Every content change writes a new row and expires the old one. There is no project
  column; project scoping is node scope.
- **Newest first means newest `valid_at` (#706).** Lists, a project's set, `include_memories`
  and the chat order memories by when each became true, with `created_at` only breaking ties.
  So a fact from a 2021 meeting read today lists with 2021, not ahead of last week's facts.
  A memory dated by a time its source states (#773) orders by the day it was noted
  (`metadata.noted_on`), not by that time: "has led the team since early 2021" from last week's
  note is recent news, and a page that keeps only the newest few must not drop it (owner,
  2026-12-06, after a side agent pointed this out). Dossier History and line labels still use the
  stated time.
  Tidying up (`tidy-memories`) gives the memories written before this their notes' days by the
  same rule. Wiki prompts show a midnight-UTC date as that day in any zone.
- **Searchable two ways:** a vector per memory (`memory_embedding_vec`), and FTS over
  content and category. A memory created while the Engine ran without an embedder gets
  its vector at the next start that has one (`MemoryService.backfillVectors`), and a
  reactivated memory without one is embedded as it comes back. `list-memories` searches the
  full text with `query`, or by meaning with `search_mode: "semantic"`, which leaves out
  memories past `max_distance` (default 0.45) and falls back to full text without an
  embedder (#560).
- **A project's memory set:** `list-memories project_of: <node id>` returns the memories
  drawn from the project's own note or from notes linking to it, for each project the node
  is filed under, most specific first: the project's own note, then notes filed under the
  fewest projects, then newest (#413, #414).
- **What a memory is about (#554):** its subjects, links to notes of the vault map's entity
  types: its person, company and project types, unless `entityTypes` lists the types (to
  add a pet, list `[person, company, project, pet]`). `create-memory` and `update-memory` take `subjects`: note titles, aliases,
  `[[links]]` or note ids. A name is matched by the note's vault path, then its title, then
  its aliases. A name no such note answers to is kept as a name and matched once one does;
  a name several notes answer to is ambiguous and links to none of them until the owner
  names one by title or path. A one-word name ("Dana") links to a person's note by its
  title or alias only when the memory's source note is that note or links to it, whenever it
  is matched, so an old memory about another Dana never joins a Dana note made later; a
  path, a note id, and a name the owner types in the memory note are exempt. Companies,
  projects and other types match one-word names freely ("Acme"). `list-memories subject_of: <node id>` returns the memories
  about a note (with `include_superseded`, their earlier versions too). Every memory result
  carries `subjects`. A new version, and a memory that replaces another (merge verdicts,
  `expire-memory superseded_by`), carry the old one's subjects; a note merge moves them to
  the kept note. The nightly sweeps give each memory they write its subjects, by full
  name. The vault map's `ownerNote` names your own person note, which is never made a
  subject except by your own edit.
  A memory saved with no subjects gets the entity notes its text names by title or alias (a
  one-word name only through its source note), plus its source note when that is one, with no
  model; tidying up (`tidy-memories`) does the same for the older ones. The Curator's `guess-memory-subjects` then asks a model about the live
  memories still left with none, and about those the free match tagged, for the names it
  missed (preview with a sample first; its own dollar limit; it only adds, and its undo
  takes back what one run wrote).
- **Tidying up, all at once:** `tidy-memories` (no model, preview by default) checks every live
  memory for the three things above that need no model: subjects its text names, a date from its
  text or its source note, and facts retired as contradicted that should be past facts instead.
  It writes them as one run, counts each memory once, and `undo: "<run>"` takes back exactly that
  run, on every memory nothing has changed since. `groups` runs only some of the three. It replaced
  three tools, one for each group; the dates and past facts those wrote are among its earlier runs
  and can be undone there. A memory you settled keeps its date. The web app's Memory page shows it
  as "Tidy up".
- **Asking by date (#1008):** `list-memories` takes days in your time zone: `true_on` (facts true
  that day, whenever they were recorded, the last day of an ended one included),
  `became_true_from`/`became_true_to`, `recorded_from`/`recorded_to`, `ended_from`/`ended_to`,
  `ended: true` for only facts that have ended, and `ended: false` to leave those out. They combine with each other and with every
  other filter. The web app's Memory page has the same ones behind Filter.
- **Nothing expires by time.** A memory stays live until something expires it. Expired
  rows stay readable:
  - `get-memory`, and `list-memories` with `include_superseded`;
  - `list-memories` with `as_of` gives what the memory itself held at a time, without what was
    recorded later;
  - `get-memory include_lineage` walks the supersede chain;
  - `get-memory include_history` lists in-place changes (`memory_history`): each
    reactivation with the expiry it cleared, and each category, metadata or subjects
    edit with the values it replaced.
  - `list-memories evidence_conversation` finds a conversation's memories in either ref
    format (`evidence_ref` stays an exact match).

  Hard purge is `expire-memory purge:true confirm:true`.
- **Undo:** what the nightly check did can be taken back, a whole run or one memory
  (the Curator's `check-memories` `undo`), from the `checked` row each change keeps in `memory_history`.
  A memory someone changed after the check stays as it is, and the answer says so. A date or subject
  from `tidy-memories` is no such change: it stays, where it fits the wording that comes back. Taking
  back an ending also retires the memory the check wrote in its place, unless that was changed or used
  since; then the answer names it, since both read as true.
  Other changes have none: content history is the chain of superseded rows, the rest is
  `memory_history`. A purge deletes both, and blanks its text where a check or a question about
  another memory quoted it.
- **`Settings/Memories.md`** is a projection of every memory, live and historical,
  rewritten once nightly by the Curator (or by `refresh-memory-note`). Edits there flow
  back:
  - a content edit versions the memory;
  - a status edit expires or reactivates it;
  - a `new:` block creates an `owner` memory;
  - removing a block does nothing.

## Who reads them

| Reader | What it reads |
| --- | --- |
| **Project wiki build** (`home-evidence.ts`, `wiki-memories.ts`) | `owner`: newest 50 vault-scoped. Then, any source, up to 40 about the project: scoped to the project node or wiki home (20 each), drawn from the build's evidence notes (`list-memories` `evidence_node_ids`; first those filed under the project, with `project_of`, most specific first, so a summary note filed under a dozen projects no longer fills the limit ahead of the project's own meetings (#551), then the rest newest first), matching the project's title, aliases or linked companies as an FTS phrase, or, last, drawn from the semantic gap-fill notes the build also shows. A name matching more than 25 memories (an employer, say) selects nothing. Rendered as `- [category] content` under `## OWNER MEMORIES` and `## MEMORIES`, after caller corrections and before signals and tasks. Seen by the planner, adjudicator, home and sub-pages. A non-owner memory over 1,000 characters is cut and marked; owner memories are never cut. A `memory_limit` omission is recorded when the limits leave memories out. |
| **Topic wiki build** (`topic.ts`) | The same selection, named by the topic's title and linked companies (not its aliases), without the project-set and gap-fill steps (a topic is no project); also reaches topic sub-pages. |
| **Caller-requested page** (`requested-page.ts`) | The project build's selection, with the notes the request's search found standing in for gap-fill (#313). Shown after the request to the planner, adjudicator and home, and appended to the page's own evidence. On a project wiki, dated, sourced and newest first, with the pairs nothing has settled, as a project build shows them (#631). A recoverable request freezes them, the pairs too, so a resumed attempt shows the same ones. On a topic wiki the heading names the topic, and the lines are dated and sourced as a topic build's are. |
| **Home or page refresh** (`refresh-wiki-page`, `home-refresh.ts`) | A home refresh selects as the project build does, and its memory proposals are saved like a full build's (#299). A sub-page rebuild takes the requested-page selection, with the notes its own search found standing in for gap-fill, dated, sourced and newest first as a project build shows them. |
| **Chats** (`chat-core` `question-memories.ts`) | What `list-memories` returns for the message as its `question`, beside that message and for the model only: the memories that always show, the rules that may apply, the memories closest to it, and the closest lines of the user's own notes ([What a question gets](#what-a-question-gets)). An item already shown in the conversation isn't shown again. The model can ask for more with `list-memories`. |
| **MCP reads** (`bearing.ts`, `list-memories`) | Only when asked (#560). `get-node` and `project-evidence` with `include_memories`: memories scoped to the node or drawn from it (the sources `chat`, `curator`, `owner` and `claude`), then those naming it as a subject (any source, #554), then its project set (any source). Preferences, corrections and rules first, then the node's own, then those about it, then the project's, newest first, up to 6,000 characters, with `memory_stats`. Each names its source for the caller to open; neither counts toward `evidence_hash`. `list-memories` with a `question` returns what a chat gets for it, and otherwise finds memories by words or by meaning. |
| **Memory check** | Each memory with its sources, the nearest memories and what the owner ruled out near it; and for a new note, the memories about its matters. |
| **Memory sweep** | None: a repeat is met when it is saved or by the check. |
| **Conversation sweep** | An FTS search per conversation, plus earlier facts by conversation ref. |
| **Not readers** | `query-nodes`, semantic note search and the org sweep don't read the memories table; `get-node` and `project-evidence` read it only with `include_memories`. |

## What a question gets

`list-memories` with `question` (`src/memories/for-question.ts`) is what the suite's own chats ask
at every message, and what other apps are told to ask. No model is called. It returns four parts,
about 2,500 tokens in all:

| Part | What is in it |
| --- | --- |
| `always` | The memories marked `always_show` (`update-memory`, at most 20): what must hold in every chat, such as an allergy. Each may be up to 500 characters. Until one is marked, the rules and preferences that name nobody and belong to no single note fill this part: the user's own word first, then the newest. |
| `rules` | The rules, preferences and corrections closest to the question *or* to the conversation before it, however weak the match. "Draft this email" resembles no rule, yet the rules for the client it goes to must be there. |
| `memories` | The memories closest in meaning, with those about someone the question names, or about the open note, ahead. A question that names nobody ("what is their budget?") means who the conversation spoke of last. An unrelated question gets none. |
| `note_lines` | The closest single lines of the user's own notes, in the notes' words, each with its day and its note. |

**Why note lines.** A memory retells a note, and it can be out of date or say more than the note
did. The dated line beside it lets whoever answers see that. On 47 questions about memories
known to be wrong, memories alone gave 12 right answers and repeated the wrong memory 29 times;
with the lines beside them it was 27 and 14 (judged by a model, 2026-12-22).

**Where the lines come from.** The Engine keeps the user's notes as single lines with a full-text
index (`note_lines`, `src/search/note-lines.ts`). Transcripts, wiki pages, the journal and the
settings notes give none, and neither do lines that are mostly links to other notes. A note is read
again when it has changed: in the background after a start, and before each question. The first start
after an upgrade reads every note, a few seconds' work for 17,000 notes.

**What is remembered.** `memory_attention` keeps when each memory was last shown for a question,
and how often.

**When it can't search by meaning** (no embedder, or it failed), it goes by words and warns
`SEMANTIC_SEARCH_UNAVAILABLE`. When the Engine can't be reached, the chat sends the message without
memories.

## One real run, traced

Project names and identifiers are left out here, per [repository safety](repository-safety.md); the counts are real.

**Project A: an on-demand first build on 2026-10-31.** Reconstructed with `list-memories
as_of` at the run's start:

| Read | Returned |
| --- | --- |
| `owner`, vault, newest 50 | 0: there are no owner memories |
| `owner`, scoped to the project's wiki home | 0 |
| `curator`, vault, newest 50 | 50 of 923 live, all extracted in the previous two and a half days |
| `curator`, scoped to the project's wiki home | 0 |

- **Relevance:** of the 50, **2 are about Project A**. Those are also the only Project A
  memories that exist; they made the cut because they were one and two days old. The
  other 48 are about other accounts and product rules, and go into every wiki's prompt.
- **No memory written back:** the build wrote no memory scoped to the home (none exists,
  even counting expired ones).

**Project B: a nightly build the same morning**, for contrast:
- 6 Project B memories existed, all from the two months before.
- The newest 50 at that moment covered only the previous two days, so **none of the six
  reached the build**. It got 50 facts about other accounts instead.

## Gaps filed

- **#297 (fixed):** wiki builds were fed the newest memories, not the project's; node scope
  meant only the home page; chat memories weren't read; sub-pages saw none. Memory changes
  still don't trigger rebuilds, by decision.
- **#298 (fixed):** accounting. Noops were counted as writes. Consolidation spend had no run
  reference, sat outside the Curator budget, and was unpriced in October (priced since the
  model moved to Qwen3.7 Plus on 10-31).
- **#299 (fixed):** prompts promised memory actions the model can't take (react to
  `contradict`, ask for updates by id); ids are no longer shown. Home refresh dropped its
  memory proposals; it now saves them. Owner memories have their own heading.
- **#313 (fixed):** caller-requested pages saw no memories.
- **#346 (fixed):** when the Engine's key ran out mid-backlog, 976 memories were added without
  consolidation and nothing but the Engine's log showed it. Such memories are now flagged, the
  caller is warned, the memory sweep stops on a spent key, and the nightly check settles them.
- **#300 (fixed):** record gaps. `valid_at` is checked (#311); deleting Memories.md no
  longer retires the memories edited there (#316); reactivations and in-place edits keep
  what they replaced; vectors are backfilled; `evidence_conversation` matches both
  conversation-ref formats; OAuth-flow clients can't claim the `curator` or `owner` source.
- **#532 (fixed):** a memory keeps its source across updates, so an `owner` or `curator`
  memory rewritten by a chat client still read as its source's own words. Updates, expiries
  and reactivations by an OAuth-flow client are still allowed, and now set `changed_by` on
  the row they write; tool results and Memories.md show it. Such a client can no longer
  write Memories.md as a node, where a `new:` block would have become an `owner` memory.
  The Obsidian chat's model gets the same rules: the plugin marks the calls its model
  makes, and the Engine treats a marked call like a signed-in chat client's.
- **#352 (closed):** consolidation and reconcile merged memories from different projects or
  accounts that read alike. Merge decisions now see each memory's source note
  (#412). `list-memories project_of` gives a project's memory set (#413), the most specific
  notes first (#414). The chat read it for the open note until it began to ask by the
  question instead.
- **#551 (fixed):** project builds took their evidence memories newest first, so summary
  notes filed under many projects filled the limit. They now take them most specific first.
- **#560 (fixed):** an MCP caller reading a note got none of the memories about it unless it
  searched `list-memories` with matching words. `include_memories` and semantic search now
  give them.
- **#706 (fixed):** a memory from an old note was dated the day it was written, so a bulk read
  of old notes (the nightly sweep's backlog, a #659 extraction run) pushed recent memories out
  of wikis and chat. Note memories are now dated by their notes, and newest first reads that
  date.
- **#773 (fixed):** a memory about the past was dated by the note that mentioned it, and
  dossiers showed that day as when the fact began. A time the fact states now dates it, as
  written (above).

With #297, facts the November memory-backlog run extracted from a project's notes reach that
project's wiki, through the evidence-note selection, instead of crowding every build.
