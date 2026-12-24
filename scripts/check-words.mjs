#!/usr/bin/env node
// Guard the words people read (docs/words.md): what a node is, is its "type", never its "kind".
//
// Reads every string, template and piece of screen text in packages/*/src, not code or comments,
// and the READMEs and docs. Where "kind" means something else, the file is listed in ALLOWED with
// what it means there. To add one, first try the word docs/words.md gives for that meaning.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** File → what "kind" means in its text. Mostly names a model passes or reads back. */
export const ALLOWED = {
  'packages/chat-core/src/board-plan-interpret.ts': 'a card\'s or a view\'s `kind`, in a prompt',
  'packages/chat-core/src/system-prompt.ts': 'a view\'s or a wiki\'s `kind`, in a prompt',
  'packages/chat-core/src/viz-emit.ts': 'a view\'s `kind`, a tool parameter',
  'packages/chat-core/src/viz-interpret.ts': 'a view\'s `kind`, and how a field is filtered, in a prompt',
  'packages/curator/src/conversation-capture-sweep.ts': 'what a capture\'s destination is, in an internal error',
  'packages/curator/src/dossier/evidence.ts': 'a label in a dossier\'s evidence; changing it would make every dossier read as changed',
  'packages/curator/src/journal/render.ts': 'kinds of fallback: ordinary English',
  'packages/curator/src/page-templates.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/prompts/adjudicate.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/prompts/page.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/prompts/topic-inference.ts': 'ordinary English, in a prompt',
  'packages/curator/src/prompts/topology.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/requested-page-pipeline.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/synthesize.ts': 'a wiki page\'s `kind`, in a prompt',
  'packages/curator/src/tools/curator-status.ts': 'a wiki\'s `kind`, a result field',
  'packages/curator/src/topology-validate.ts': 'a wiki page\'s `kind`, in an error a model reads',
  'packages/engine/src/mcp/tools/get-node.ts': 'a wiki change\'s `kind`, a result field',
  'packages/engine/src/mcp/tools/memories.ts': 'a memory\'s evidence `kind`, a tool parameter',
  'packages/engine/src/mcp/tools/memory-consolidation.ts': 'ordinary English, in a prompt',
  'packages/engine/src/mcp/tools/memory-evidence.ts': 'a memory\'s evidence `kind`, a tool parameter',
  'packages/engine/src/memories/check-packets.ts': 'a memory\'s category, in a prompt',
  'packages/engine/src/memories/service.ts': 'a memory\'s evidence `kind`, a tool parameter',
};

const WORD = /\bkinds?\b/i;
// Prose has a space; a label can be the word alone, capitalized. A lone lowercase word is code.
const reads = (text) => /\S\s+\S/.test(text) || /^\s*Kinds?\s*$/.test(text);
const looksLikeSql = (text) => /\b(SELECT|INSERT (OR \w+ )?INTO|UPDATE|DELETE FROM|CREATE (TABLE|INDEX|TRIGGER)|ALTER TABLE|WHERE)\b/.test(text);
// In docs "kind" is also plain English, so only its use for a node's type is caught.
const DOC_WORD = /\b(kinds? of (notes?|nodes?)|(note|node|entity|starter) kinds?|(project|task|meeting|person|company|topic|wiki|transcript|daily-note) kind)\b/i;

/** The readable phrases in one source file that say "kind", as { line, text }. */
export function findInSource(ts, name, source) {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const check = (node, text) => {
    if (WORD.test(text) && reads(text) && !looksLikeSql(text)) {
      found.push({ line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1, text: text.replace(/\s+/g, ' ').trim() });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isTemplateExpression(node)) {
      check(node, node.head.text + node.templateSpans.map((span) => `…${span.literal.text}`).join(''));
      node.templateSpans.forEach((span) => visit(span.expression));
      return;
    }
    if (ts.isStringLiteralLike(node) && !ts.isLiteralTypeNode(node.parent)) check(node, node.text);
    else if (ts.isJsxText(node)) check(node, node.text);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The lines of a document that call a node's type a "kind". */
export function findInDoc(text) {
  return text.split('\n').flatMap((line, index) => (DOC_WORD.test(line) ? [{ line: index + 1, text: line.trim() }] : []));
}

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.(d|test)\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function main() {
  const ts = createRequire(import.meta.url)('typescript');
  const packages = readdirSync(join(root, 'packages')).map((name) => join(root, 'packages', name));
  const problems = [];
  const used = new Set();
  for (const path of packages.map((dir) => join(dir, 'src')).filter(existsSync).flatMap(sourceFiles)) {
    const name = relative(root, path).split('\\').join('/');
    const found = findInSource(ts, name, readFileSync(path, 'utf8'));
    if (found.length === 0) continue;
    if (Object.hasOwn(ALLOWED, name)) used.add(name);
    else problems.push(...found.map((hit) => ({ name, ...hit })));
  }
  const docs = [join(root, 'README.md'), ...readdirSync(join(root, 'docs')).filter((name) => name.endsWith('.md') && name !== 'words.md').map((name) => join(root, 'docs', name)), ...packages.map((dir) => join(dir, 'README.md'))];
  for (const path of docs.filter(existsSync)) problems.push(...findInDoc(readFileSync(path, 'utf8')).map((hit) => ({ name: relative(root, path), ...hit })));
  const stale = Object.keys(ALLOWED).filter((name) => !used.has(name));

  if (problems.length > 0) {
    console.error(`\n✗ "kind" where people read it. A node has a type (docs/words.md):\n`);
    for (const { name, line, text } of problems) console.error(`  ${name}:${line}  ${text.slice(0, 160)}`);
    console.error('\n  If it means something else, use the word docs/words.md gives for it, or list the file in scripts/check-words.mjs.\n');
  }
  if (stale.length > 0) console.error(`\n✗ No longer says "kind", so take it out of ALLOWED in scripts/check-words.mjs: ${stale.join(', ')}\n`);
  if (problems.length > 0 || stale.length > 0) process.exit(1);
  console.log('✓ Words people read follow docs/words.md');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
