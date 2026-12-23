# Examples

The installer offers both samples when you create a new notes folder, and an answers file asks
for one with `vault.sample: "tidy"` or `"messy"`. A sample is copied, so these folders stay as
they are.

## `sample-vault/`

The notes of a small studio, for someone who wants to see what Remembrancer does before using
their own (#610). Nothing in it is real: every person, company and project is made up. It is
about 120 notes, each with its kind, so an install has nothing to review.

- **Five projects** at different stages. *Northwind Online Ordering* is the fullest, with 16
  meetings and 15 tasks: a launch date that moved, a pilot with numbers before and after a
  change, and open questions. It is the one to try a project wiki on.
- **A theme across them all**, accessibility: a screen reader and phone orders at the grocer,
  large-print cards at the café, beds at wheelchair height in the garden, pale links on the
  studio's own site. No note sums it up, which leaves that to a topic wiki.
- **Meetings**, two of them with a transcript and two still to come; **tasks** that are open,
  done, blocked by others, late and dropped; **people**, **companies**, **daily notes** and a
  few **reference notes**.

The last screen of the install suggests a wiki for that project. It builds nothing by itself:
a first build is a paid call.

The notes are plain files: edit them by hand. Two rules keep them working, and
`packages/installer/test/sample.test.ts` checks both:

- **Write every date as `YYYY-MM-DD`**, never with a month's name. The installer moves the dates
  by whole weeks as it copies the notes, so that the sample's day, 2026-10-14 (a Wednesday), falls
  in the week of the install. Weekdays in the text stay right.
- **Every `[[link]]` names a note in the sample.**

## `messy-vault/`

A made-up notes dump, the kind Remembrancer is meant to sort (#650). Nothing in it is real:
every person, company, book and recipe is invented. It is about 150 notes exported from
three apps, each in its own folder and its own style, holding the same five kinds of note
mixed together: meetings, recipes, book notes, journal entries and contacts.

What it holds for the organizing tools to find:

- **No kinds.** No note has a `types` line. The installer sorts the Bear notes by their
  `#tags` (`#meeting`, `#books`, `#people`…) and half the Evernote notes by their `tags`
  property; the rest are left for `survey-nodes` and `cleanup-report`.
- **A tag that names no kind.** `#imported` is on every Bear note, and `reading` on some
  Evernote book notes; neither starts ticked.
- **Dates in other forms.** Notion meetings write their date as `March 4, 2019` or
  day-first (`28/12/2015`), and some Evernote meetings say `date: TBD`. Evernote notes
  carry a `created` timestamp. `recover-dates` reads them.
- **Names with no note.** Meeting attendees are `[[links]]`, some unquoted, to people who
  have no note of their own. `find-missing-nodes` lists them.
- **Copies.** One Evernote note was exported twice (`… (1).md`), and one was copied and
  then edited (`… copy.md`). `find-duplicate-nodes` finds both, and `merge-nodes` folds them.
- **Fields no kind defines.** `source`, `author` and `attendees` on Evernote notes.

The notes were written once from the fixture the survey tests use
(`packages/engine/tests/survey/mixed-export-fixture.ts`), with the messiness above added.
They are plain files now: edit them by hand.
