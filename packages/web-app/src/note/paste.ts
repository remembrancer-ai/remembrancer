import Turndown from 'turndown';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * Pasting as Obsidian does it (#989). What is copied from a web page comes as Markdown, by the converter Obsidian
 * uses, and an address pasted over words makes a link of them. In code, and in the Markdown view, all is pasted as
 * the text it is.
 */

/** What Markdown has a way to write. Without any of it, the text that was copied along says the same, and isn't escaped. */
const FORMATTED = 'a[href], a.internal-link[data-href], b, strong, i, em, s, del, strike, mark, code, pre, h1, h2, h3, h4, h5, h6, ul, ol, table, blockquote, hr, img';
/** Tables that lay out a page, as in mail, not ones of values. */
const LAYOUT = 'table, h1, h2, h3, h4, h5, h6';
/** More than this takes long enough to be felt. */
const LONGEST = 3_000_000;

const NUMBER = 'data-number';

const replaceBy = (from: Element, to: string): void => { const made = from.ownerDocument.createElement(to); made.append(...from.childNodes); from.replaceWith(made); };
const unwrap = (from: Element): void => from.replaceWith(...from.childNodes);

/** Puts right what pages and programs write in ways of their own. */
function tidy(body: HTMLElement): void {
  for (const one of body.querySelectorAll('script, style, noscript, template, title, svg')) one.remove();
  // Google Docs puts all of it in a <b> that isn't bold, and says what is by style.
  const docs = body.querySelector('[id^="docs-internal-guid"]') !== null;
  for (const one of body.querySelectorAll<HTMLElement>('b, strong')) if (/^(?:normal|[1-4]00)$/.test(one.style.fontWeight)) unwrap(one);
  if (docs) for (const span of body.querySelectorAll('span')) {
    const { fontWeight, fontStyle, textDecoration, textDecorationLine } = span.style;
    const marks = [/line-through/.test(textDecoration || textDecorationLine) ? 'del' : '', fontStyle === 'italic' ? 'em' : '', Number(fontWeight) >= 600 || fontWeight === 'bold' ? 'strong' : ''].filter(Boolean);
    if (!span.closest('h1, h2, h3, h4, h5, h6')) for (const mark of marks) { const made = body.ownerDocument.createElement(mark); made.append(...span.childNodes); span.append(made); }
    unwrap(span);
  }
  // Two in a row would be written as **one****two**.
  for (const one of body.querySelectorAll('b, strong, i, em, s, del, strike')) for (let next = one.nextSibling; next && next.nodeName === one.nodeName; next = one.nextSibling) { one.append(...next.childNodes); next.remove(); }
  // A list right in a list belongs to the item before it.
  for (const list of body.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol')) if (list.previousElementSibling?.nodeName === 'LI') list.previousElementSibling.append(list);
  // Many put the text of an item in a paragraph, which would be written with an empty line after it.
  for (const item of body.querySelectorAll('li')) { const texts = [...item.children].filter((one) => one.nodeName === 'P' || one.nodeName === 'DIV'); if (texts.length === 1) unwrap(texts[0]!); }
  // The number each item is shown with: its own, or one more than that of the item before it.
  for (const list of body.querySelectorAll('ol')) {
    let number = Number(list.getAttribute('start') ?? 1) - 1;
    for (const item of list.children) if (item.nodeName === 'LI') item.setAttribute(NUMBER, String(number = Number(item.getAttribute('value') ?? number + 1)));
  }
  for (const table of [...body.querySelectorAll('table')].reverse()) if (table.getAttribute('role') === 'presentation' || table.querySelector(LAYOUT) || table.querySelectorAll('td, th').length < 2) {
    for (const cell of table.querySelectorAll('caption, td, th')) replaceBy(cell, 'div');
    table.replaceWith(...table.querySelectorAll(':scope > div, :scope > * > tr > div, :scope > tr > div'));
  }
  for (const button of body.querySelectorAll('pre button')) button.remove();
  for (const line of body.querySelectorAll('pre br')) line.replaceWith('\n');
  const texts = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) texts.currentNode.nodeValue = texts.currentNode.nodeValue!.replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '');
}

/** An address in the brackets of a link: only what would end it there is written another way. */
const inBrackets = (address: string): string => (/^[^()\s<>]*(?:\([^()\s<>]*\)[^()\s<>]*)*$/.test(address) ? address : address.replace(/[()\s<>]/g, (sign) => `%${sign.charCodeAt(0).toString(16).padStart(2, '0')}`));
/** Markdown as the words of a link: a bracket would end them, except of a picture or in code. */
const inLabel = (words: string): string => words.split(/(!\[[^\]]*\]\([^)]*\)|`[^`]*`)/).map((part, i) => (i % 2 === 1 ? part : part.replace(/(?<!\\)[[\]]/g, '\\$&'))).join('');
const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim();

const PART = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BODY|D[DLT]|DIV|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6R]|HEADER|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|T[DHR]|UL)$/;
/** What comes after a line break: another one, more of the same line, or null at the end of its part, where a break shows as nothing. */
function afterBreak(node: Node): Node | null {
  for (let at: Node | null = node; at && !PART.test(at.nodeName); at = at.parentNode) for (let next = at.nextSibling; next; next = next.nextSibling) if (next.nodeName === 'BR' || next.nodeName === 'IMG' || next.textContent!.trim() !== '') return PART.test(next.nodeName) ? null : next;
  return null;
}

/** The language a page says its code is in. */
const languageOf = (pre: Element, code: Element): string => /(?:language|lang|highlight-source)-([\w+#-]+)/.exec([code, pre, pre.parentElement].map((one) => one?.getAttribute('class') ?? '').join(' '))?.[1] ?? '';

/** Rows and columns as they are seen: a cell over several has its text in the first. */
function gridOf(table: HTMLTableElement, text: (cell: HTMLElement) => string): string[][] {
  const grid: string[][] = [...table.rows].map(() => []);
  [...table.rows].forEach((row, r) => {
    let c = 0;
    // None goes past its part of the table; 0 is to the end of it.
    const left = (row.parentElement as HTMLTableSectionElement).rows.length - row.sectionRowIndex;
    for (const cell of row.cells) {
      while (grid[r]![c] !== undefined) c++;
      for (let down = 0; down < Math.min(cell.rowSpan || left, left); down++) for (let over = 0; over < Math.min(cell.colSpan || 1, 50); over++) grid[r + down]![c + over] = down + over === 0 ? text(cell) : '';
    }
  });
  const width = Math.max(...grid.map((row) => row.length));
  return grid.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? '')).filter((row) => row.some((cell) => cell !== ''));
}

const service = new Turndown({ headingStyle: 'atx', hr: '---', bulletListMarker: '-', codeBlockStyle: 'fenced', emDelimiter: '*' });
// Only what would be read as Markdown: snake_case, 2 * 3 and [1] stay as they are.
service.escape = (text) => text
  .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
  .replace(/`|~~|==(?=\S)|\[(?=\[|[^\]\n]*\][([:])|<(?=[a-z/!?])/gi, '\\$&')
  .replace(/\*(?=\S)|(?<=\S)\*/g, '\\*')
  .replace(/(?<![\p{L}\p{N}])_(?=\S)|(?<=\S)_(?![\p{L}\p{N}])/gu, '\\_')
  .replace(/^(\s*)(#{1,6}\s|[-+]\s|>|-{3,}\s*$|={3,}\s*$)/, '$1\\$2')
  .replace(/^(\s*\d+)([.)]\s)/, '$1\\$2');
service.addRule('heading', { filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], replacement: (content, node) => (oneLine(content) === '' ? '' : `\n\n${'#'.repeat(Number(node.nodeName[1]))} ${oneLine(content)}\n\n`) });
// Two in a row start a new paragraph.
service.addRule('break', { filter: 'br', replacement: (_, node) => {
  let before = node.previousSibling;
  while (before && before.nodeName !== 'BR' && before.nodeName !== 'IMG' && before.textContent!.trim() === '') before = before.previousSibling;
  const next = before?.nodeName === 'BR' ? null : afterBreak(node);
  return next === null ? '' : next.nodeName === 'BR' ? '\n\n' : '  \n';
} });
service.addRule('quote', { filter: 'blockquote', replacement: (content) => `\n\n${content.trim().replace(/^/gm, '> ').replace(/^> $/gm, '>')}\n\n` });
service.addRule('struck', { filter: ['s', 'del', 'strike' as 'del'], replacement: (content) => `~~${content}~~` });
service.addRule('marked', { filter: 'mark', replacement: (content) => `==${content}==` });
service.addRule('box', { filter: (node) => node.nodeName === 'INPUT' && node.getAttribute('type') === 'checkbox', replacement: (_, node) => ((node as Element).closest('li') ? `[${(node as Element).hasAttribute('checked') ? 'x' : ' '}] ` : '') });
service.addRule('item', { filter: 'li', replacement: (content, node) => {
  const item = node as HTMLLIElement, list = item.parentElement, box = item.getAttribute('role') === 'checkbox' ? `[${item.getAttribute('aria-checked') === 'true' ? 'x' : ' '}] ` : '';
  const mark = list?.nodeName === 'OL' ? `${item.getAttribute(NUMBER)}. ` : '- ';
  const text = (box + content.trim()).replace(/^(\[[ x]\])\s+/, '$1 ').replace(/\n(?=.)/g, `\n${' '.repeat(mark.length)}`);
  return `${mark}${text}${item.nextElementSibling ? '\n' : ''}`;
} });
service.addRule('code', { filter: 'pre', replacement: (_, node) => {
  const pre = node as HTMLElement, codes = [...pre.querySelectorAll('code')], [code = pre] = codes;
  // One that isn't right in it has a title bar beside it, as in a chat. Of several, each may be a line.
  const said = codes.length === 1 && code.parentElement !== pre ? code.textContent! : codes.length > 1 && !pre.textContent!.trim().includes('\n') ? codes.map((one) => one.textContent).join('\n') : pre.textContent!;
  const text = said.replace(/^\n|\s+$/g, '');
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map(([ticks]) => ticks.length + 1)));
  return text.trim() === '' ? '' : `\n\n${fence}${languageOf(pre, code)}\n${text}\n${fence}\n\n`;
} });
service.addRule('link', { filter: (node) => node.nodeName === 'A', replacement: (content, node) => {
  const link = node as HTMLAnchorElement, href = link.getAttribute('href') ?? '', text = oneLine(content).replace(/^#{1,6} /, '');
  // Copied from Obsidian's own reading view.
  const own = link.classList.contains('internal-link') ? link.getAttribute('data-href') : null;
  if (own) return own === link.textContent ? `[[${own}]]` : `[[${own}|${link.textContent}]]`;
  if (text === '' || !/^(?:https?|mailto|tel|obsidian):/i.test(href)) return text;
  return link.textContent!.trim().replace(/\/$/, '') === href.replace(/\/$/, '') ? href : `[${inLabel(text)}](${inBrackets(href)})`;
} });
service.addRule('image', { filter: 'img', replacement: (_, node) => {
  const src = (node as Element).getAttribute('src') ?? '', dot = (node as Element).getAttribute('width') === '1';
  return /^https?:/i.test(src) && !dot ? `![${oneLine((node as Element).getAttribute('alt') ?? '').replace(/[[\]|]/g, ' ').trim()}](${inBrackets(src)})` : '';
} });
service.addRule('table', { filter: 'table', replacement: (_, node) => {
  const { caption } = node as HTMLTableElement, title = caption ? oneLine(service.turndown(caption)) : '';
  const [head, ...rows] = gridOf(node as HTMLTableElement, (cell) => oneLine(service.turndown(cell)).replace(/\|/g, '\\|'));
  if (!head) return title;
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return `\n\n${title && `${title}\n\n`}${[line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n')}\n\n`;
} });

/** What a page says, as Markdown. Null when it is all plain text. */
export function markdownOf(html: string): string | null {
  if (html.length > LONGEST) return null;
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  tidy(body);
  if (!body.querySelector(FORMATTED)) return null;
  // A line across at either end divides it from what wasn't copied.
  return service.turndown(body).replace(/^\n+|\s+$/g, '').replace(/^(?:---\n+)+(?=.)|(?:\n+---)+$/g, '') || null;
}

const ITEM = /^(?:[-*+]|\d+[.)]) /;
/** Lists that can start right under a text. */
const FIRST = /^(?:[-*+]|1[.)]) /;
const BLOCK = /^(?:#{1,6} |[-*+] |\d+[.)] |>|\||`{3}|---$)/;

/** What a line is before its text: how a further line of the same item or quote starts, and where its last mark is when that is of an item. */
function leadOf(before: string): { under: string; outer: string; mark: number | null; inItem: boolean; isHeading: boolean; isTask: boolean; inText: boolean } {
  let at = 0, under = '', outer = '', mark: number | null = null, inItem = false, isTask = false;
  for (;;) {
    const quote = /^[ \t]*>[ ]?/.exec(before.slice(at));
    if (quote) { under += quote[0]; at += quote[0].length; mark = null; isTask = false; continue; }
    const item = /^([ \t]*)((?:[-*+]|\d+[.)])[ \t]+)(\[[^\]]\][ \t]+)?/.exec(before.slice(at));
    if (!item) break;
    outer = under + item[1]!;
    under = outer + (item[1]!.includes('\t') ? '\t' : ' '.repeat(item[2]!.length));
    mark = at + item[1]!.length;
    inItem = true;
    isTask = item[3] !== undefined;
    at += item[0].length;
  }
  const [lead, space, heading] = /^([ \t]*)(#{1,6}[ \t]+)?/.exec(before.slice(at))!;
  return { under: under + space!, outer, mark, inItem, isHeading: heading !== undefined, isTask, inText: at + lead.length < before.length };
}

/** Markdown put in the place of what is selected, so that it is still read as what it is there: in an item, in a quote, or in the middle of a line. Null where it can't be. */
export function placed(state: EditorState, markdown: string): { from: number; to: number; insert: string } | null {
  const { from, to } = state.selection.main, line = state.doc.lineAt(from), before = state.sliceDoc(line.from, from), end = state.doc.lineAt(to);
  const { under, outer, mark, inItem, isHeading, isTask, inText } = leadOf(before), empty = under.trimEnd(), lines = markdown.split('\n'), [first] = lines as [string];
  const beside = (number: number): string => (number < 1 || number > state.doc.lines ? '' : state.doc.line(number).text.replace(/^[ \t>]+/, '').trim());
  // Right under a text, what isn't a list from its start would go on that text.
  const joins = BLOCK.test(first) && !FIRST.test(first) && !inText && beside(line.number - 1) !== '', apart = joins && !inItem && !isHeading ? `\n${under}` : '';
  const further = (start: string): string => lines.map((one, i) => (i === 0 ? one : one === '' ? start.trimEnd() : start + one)).join('\n');
  // What comes after it stays apart from it too.
  const last = lines.at(-1)!, after = state.sliceDoc(to, end.to).trim(), below = beside(end.number + 1);
  const tail = !(BLOCK.test(last.trimStart()) || /^ {2,}\S/.test(last)) ? '' : after !== '' ? `\n${empty}\n${under}` : below !== '' && !ITEM.test(below) && !/^(?:#|`{3}|---$)/.test(last) ? `\n${empty}` : '';
  // In an empty item, a list goes on that item's own.
  if (mark !== null && !inText && ITEM.test(first)) return { from: line.from + mark, to, insert: (joins ? `\n${outer}` : '') + further(outer) + tail };
  // A title or an item alone, in a line that is something already, is its words.
  if (lines.length === 1) return { from, to, insert: inText || mark !== null || isHeading ? markdown.replace(/^(?:#{1,6} |(?:[-*+]|\d+[.)]) (?:\[[ x]\] )?|> )/, '') : apart + markdown + tail };
  if (/^\s*\|/.test(before)) return null;
  if (BLOCK.test(first) && (inText || isHeading || isTask)) return { from, to, insert: `\n${mark !== null && FIRST.test(first) ? '' : `${empty}\n`}${under}${further(under)}${tail}` };
  return { from, to, insert: `${apart}${further(under)}${tail}` };
}

type Tree = ReturnType<typeof syntaxTree>;
/** Whether a place is inside a part of the text of these names, also at the end of code that isn't closed yet. */
function within(tree: Tree, at: number, names: RegExp): boolean {
  for (const side of [-1, 1] as const) for (let node: Tree['topNode'] | null = tree.resolveInner(at, side); node; node = node.parent) {
    if (!names.test(node.name) || node.from >= at || node.to < at) continue;
    if (node.to > at || node.name === 'CodeBlock' || (node.name === 'FencedCode' && node.getChildren('CodeMark').length < 2)) return true;
  }
  return false;
}
const treeOf = (state: EditorState): Tree => ensureSyntaxTree(state, state.selection.main.to, 200) ?? syntaxTree(state);

/** The words selected as a link to an address, or null when either isn't one. */
export function linked(state: EditorState, text: string): { from: number; to: number; insert: string } | null {
  const address = text.trim(), { from, to } = state.selection.main, words = state.sliceDoc(from, to), shown = words.trim();
  if (!/^(?:https?:\/\/|mailto:)\S+$/i.test(address) || shown === '' || /\n|\]\(|\[\[|^(?:https?:\/\/|mailto:)\S+$/i.test(shown)) return null;
  const tree = treeOf(state);
  if ([from, to].some((at) => within(tree, at, /^(?:Link|URL|Autolink|Image)$/))) return null;
  return { from: from + words.indexOf(shown), to: from + words.indexOf(shown) + shown.length, insert: `[${inLabel(shown)}](${inBrackets(address)})` };
}

/** Whether what was copied is text with a picture of it, as spreadsheets give, not a picture alone. */
export const isText = (data: DataTransfer | null): boolean => {
  const html = data?.getData('text/html') ?? '';
  return html !== '' && new DOMParser().parseFromString(html, 'text/html').body.textContent!.trim() !== '';
};

/** Pastes a page as Markdown, or an address over words as a link. False: it is pasted as the text it is. */
export function pasteFormatted(view: EditorView, data: DataTransfer | null): boolean {
  const { state } = view, { from, to } = state.selection.main;
  // Code copied from an editor comes with its colors, and is text all the same.
  if (!data || state.selection.ranges.length > 1 || data.types.includes('vscode-editor-data')) return false;
  const tree = treeOf(state);
  if ([from, to].some((at) => within(tree, at, /Code(?:Block)?$|^(?:HTML|Comment)(?:Block|Tag)?$/))) return false;
  const html = data.getData('text/html'), markdown = html === '' ? null : markdownOf(html);
  const change = linked(state, data.getData('text/plain')) ?? (markdown === null ? null : placed(state, markdown));
  if (!change) return false;
  view.dispatch({ changes: change, selection: { anchor: change.from + change.insert.length }, scrollIntoView: true, userEvent: 'input.paste' });
  return true;
}
