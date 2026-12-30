import { GFM, parser } from '@lezer/markdown';
import { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { TFile, type App, type Editor } from 'obsidian';
import { rewriteLinks } from '@vault/client-core/form';
import { linesAt, linkLine, ListReader, readTyped, type TypedLine } from '@vault/client-core/lines';
import type { VaultSettings } from '@vault/settings-registry';

/**
 * A line that becomes a node, in the editor it is in (#814, #1030): what it is and what is under it, the
 * links in the text it takes along, and the link put in its place. The one module of the plugin that
 * changes the text of an open editor (`test/writes.test.ts`).
 */

const MARKDOWN = parser.configure(GFM);
const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
/** Where a line is a part of something, and a link in its place would break that. */
const NO_LINE = new Set(['Table', 'FencedCode', 'CodeBlock']);

/** Said when `readLineIn` finds no line of its own. */
export const NOT_A_LINE = "This line is part of a table, of code or of the note's properties, so it can't become a node.";

/** Said for a line of a page Engine writes: its next build would write over the link. */
export const ENGINES_PAGE = "Remembrancer writes this page itself, so a line of it can't become a node.";

/**
 * The line `from` is in: a list item with all that is under it, or else the one line. `from` to `to` is
 * what was typed for its type, which is left out; the same place twice when there is none. Null for a line
 * of a table, of code or of the properties.
 *
 * Read with the Markdown parser the web app's editor uses, so both take the same lines along. Obsidian's own
 * tree of a text says what each character is, not what an item holds.
 */
export function readLineIn(text: string, range: { from: number; to: number }, type: string | null = null): TypedLine | null {
  const properties = FRONTMATTER.exec(text)?.[0].length ?? 0;
  if (range.from < properties) return null;
  // The properties at the top are no Markdown: a list in them is no list of the text.
  const tree = MARKDOWN.parse(text.slice(0, properties).replace(/[^\n]/g, ' ') + text.slice(properties));
  const doc = Text.of(text.split('\n')), line = doc.lineAt(range.from);
  const start = line.from + /^[\s>]*/.exec(line.text)![0].length;
  for (let node: SyntaxNode | null = tree.resolveInner(start, 1); node !== null; node = node.parent) {
    if (NO_LINE.has(node.name)) return null;
  }
  return readTyped(new ListReader(doc, tree), range, type);
}

/**
 * Text that moves from the note at `sourcePath` into the one at `path`. A link in it that would lead somewhere
 * else from there (a relative address, a heading of the note it was in) is written again, the way Obsidian
 * writes a link from there; every other link is left as typed.
 */
export function movedText(app: App, text: string, sourcePath: string, path: string): string {
  const source = app.vault.getAbstractFileByPath(sourcePath);
  return rewriteLinks(text, (link) => {
    const dest = link.path === ''
      ? (link.subpath !== '' && source instanceof TFile ? source : null)
      : app.metadataCache.getFirstLinkpathDest(link.path, sourcePath);
    if (dest === null) return null;                 // no such note here: nothing to keep pointing at
    if (link.path !== '' && app.metadataCache.getFirstLinkpathDest(link.path, path) === dest) return null;
    // Obsidian writes a link to anything but a note as an embed; whether it is one stays as typed.
    const written = app.fileManager.generateMarkdownLink(dest, path, link.subpath, link.alias ?? undefined).replace(/^!/, '');
    return `${link.embed ? '!' : ''}${written}`;
  });
}

/** Puts `insert` where lines were, and the cursor after it. False when they changed meanwhile, or are there
 *  more than once and not where they were: then the text is left alone. */
export function replaceLines(editor: Editor, was: { from: number; was: string }, insert: string): boolean {
  const from = linesAt(editor.getValue(), was.from, was.was);
  if (from === null) return false;
  editor.replaceRange(insert, editor.offsetToPos(from), editor.offsetToPos(from + was.was.length));
  editor.setCursor(editor.offsetToPos(from + insert.length));
  return true;
}

/** Takes what was typed for a type off a line that stays the link it was; with `task`, its checkbox too. */
export function dropTyped(editor: Editor, line: TypedLine, task: VaultSettings | null): void {
  const was = line.was.split('\n')[0]!, now = linkLine(line, task);
  const from = linesAt(editor.getValue(), line.from, line.was);
  if (from !== null && was !== now) replaceLines(editor, { from, was }, now);
}
