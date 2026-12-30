import type { App, Editor } from 'obsidian';
import type { VaultSettings } from '@vault/settings-registry';
import type { TaskSchema } from '../engine/task-schema.js';
import { inlineReferenceLinks, lineBody, readLine, referenceDefinitions } from '@vault/client-core/form';
import { readNode } from '@vault/client-core/lines';
import { movedText, NOT_A_LINE, readLineIn, replaceLines } from './line-link.js';
import type { TaskWriter } from './task-writer.js';

/**
 * "Convert line to task" (#814): make a task note from the cursor's line and leave a link to it
 * where the text was. In a list the bullets under the line go with it, as they do when `#` makes a
 * node of a line (#1030). With several lines selected, the first is the task and the others its body.
 */

export interface ConvertDeps {
  writer: TaskWriter;
  schema(): TaskSchema | null;
  vault(): { vault: VaultSettings; timeZone: string | null };
  notify(message: string): void;
  now?(): Date;
}

/** Editors with a conversion still being written: a second press of the hotkey makes no second task. */
const converting = new WeakSet<Editor>();

/** Several selected lines: the first is the task, the others its text. */
function readSelection(lines: readonly string[], all: string, schema: TaskSchema, vault: VaultSettings) {
  // A reference-style link in what moves would leave its definition behind in this note: it moves
  // written inline (#836). Whole, so a fenced block in the selection stays code (Codex, #865);
  // nothing it writes adds a line.
  const [first = '', ...rest] = inlineReferenceLinks(lines.join('\n'), referenceDefinitions(all)).split('\n');
  const read = readLine(first, schema, vault);
  return { ...read, text: lineBody(rest, read.links, read.cutFrom) };
}

export async function convertLineToTask(app: App, editor: Editor, sourcePath: string, deps: ConvertDeps): Promise<void> {
  const unavailable = deps.writer.unavailable();
  const schema = deps.schema();
  if (unavailable !== null || schema === null) { deps.notify(unavailable ?? 'Task tools are not ready.'); return; }
  if (converting.has(editor)) return;

  const from = editor.getCursor('from');
  const to = editor.getCursor('to');
  // A selection that ends at the start of a line does not take that line.
  const last = to.line > from.line && to.ch === 0 ? to.line - 1 : to.line;
  const { vault } = deps.vault();
  const all = editor.getValue();
  const start = editor.posToOffset({ line: from.line, ch: 0 });
  let lines: { from: number; was: string };
  let read: ReturnType<typeof readSelection>;
  if (last > from.line) {
    const was = all.slice(start, editor.posToOffset({ line: last, ch: editor.getLine(last).length }));
    lines = { from: start, was };
    read = readSelection(was.split('\n'), all, schema, vault);
  } else {
    const line = readLineIn(all, { from: start, to: start });
    if (line === null) { deps.notify(NOT_A_LINE); return; }
    lines = line;
    read = readNode(line, schema, vault);
  }
  if (read.title === '') { deps.notify('Nothing on this line to make a task from.'); return; }

  converting.add(editor);
  try {
    const created = await deps.writer.create({ title: read.title, fields: read.fields, body: path => movedText(app, read.text, sourcePath, path) });
    if (created === null) return;
    // The note was made while the editor stayed live: the link goes in only if the lines are as read.
    const link = `${read.prefix}${app.fileManager.generateMarkdownLink(created.file, sourcePath)}${read.blockId === null ? '' : ` ^${read.blockId}`}`;
    if (!replaceLines(editor, lines, link)) {
      deps.notify(`Made “${created.file.basename}”. The line changed meanwhile, so it was left as it is.`);
    }
  } finally {
    converting.delete(editor);
  }
}
