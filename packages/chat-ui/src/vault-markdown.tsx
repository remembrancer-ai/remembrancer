import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { calloutLook, FOLDS } from './callout-looks.js';
import type { PreviewRef } from './preview-ref.js';
import { wikilinksToMarkdownLinks, parseVaultEmbed, parseVaultHeading, parseVaultHref } from './chat-wikilinks.js';
import { useRenderVaultCode, type VaultCode } from './vault-code.js';
import { useVaultEmbeds, type VaultEmbed } from './vault-embeds.js';
import { useRenderVaultLink } from './vault-links.js';
import { withoutComments } from './obsidian-comments.js';

/**
 * A note's or a message's Markdown, as one renderer for chat and the board's One note view (#637):
 * GFM (tables, task lists with read-only boxes, strikethrough), safe links, [[wikilinks]] as preview
 * buttons (aliases and headings read as Obsidian reads them, an embed as a link to its file), and the
 * Obsidian syntax plain Markdown lacks: callouts, `==highlights==` and `#tags`. Comments are hidden, as
 * Obsidian hides them (`withoutComments`, #818); any other raw HTML in the text is never rendered
 * (react-markdown's default) and shows as text.
 */

type Plugin = NonNullable<Options['remarkPlugins']>[number];

/** The few fields of an mdast node the plugin below reads and writes. `data.hName` and
 *  `data.hProperties` are how mdast tells hast which element to make. */
interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** `> [!note] Title`, `[!note]-` (it folds, and starts folded) or `[!note]+` (it folds, and starts open): the
 *  marker and kind at the start of a quote; the title is the rest of its first line. */
const CALLOUT_RE = /^\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*/;
/** A `#tag` (letters, digits, `_`, `-`, `/`, at least one of them not a digit) after the start of the text, a
 *  space or an opening bracket or quote. */
const TAG_RE = /(^|[\s(\[{"'])#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;
/** The `==` on either side of a highlight; a longer row of `=` is none. */
const MARK_RE = /(?<!=)==(?!=)/g;

const element = (hName: string, className: string | null, children: MdNode[]): MdNode => ({
  // An mdast node mdast-util-to-hast knows how to walk; `hName` makes it the element asked for.
  type: 'emphasis', data: { hName, ...(className ? { hProperties: { className: [className] } } : {}) }, children,
});

function splitTags(value: string): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(TAG_RE)) {
    const from = m.index + m[1]!.length;
    if (from > last) out.push({ type: 'text', value: value.slice(last, from) });
    out.push(element('span', 'vm-tag', [{ type: 'text', value: `#${m[2]!}` }]));
    last = m.index + m[0].length;
  }
  if (out.length === 0) return [{ type: 'text', value }];
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

/** `==text==`, which may have bold words, links or code in it. As with `**`, nothing after the first `==` or
 *  before the last is a space, so `a == b and c == d` is only text. */
function highlights(children: MdNode[]): MdNode[] {
  if (!children.some(child => child.type === 'text' && child.value?.includes('=='))) return children;
  const out: MdNode[] = [];
  /** Where the last `==` that can start a highlight stands in `out`. */
  let open = -1;
  children.forEach((child, i) => {
    if (child.type !== 'text' || typeof child.value !== 'string') { out.push(child); return; }
    const { value } = child;
    let last = 0;
    for (const { index } of value.matchAll(MARK_RE)) {
      if (index > last) out.push({ type: 'text', value: value.slice(last, index) });
      last = index + 2;
      const before = index > 0 ? value[index - 1]! : i > 0 ? 'x' : ' ', after = last < value.length ? value[last]! : i < children.length - 1 ? 'x' : ' ';
      if (open >= 0 && open < out.length - 1 && /\S/.test(before)) {
        out.splice(open, out.length - open, element('mark', 'vm-mark', out.slice(open + 1)));
        open = -1;
      } else {
        if (/\S/.test(after)) open = out.length;
        out.push({ type: 'text', value: '==' });
      }
    }
    if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  });
  return out;
}

/** Highlights and tags in text, never inside code (code nodes hold a value, not text children) nor
 *  inside a link's text (a URL's `#fragment`, a wikilink's title). */
function inlineMarks(node: MdNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = highlights(node.children).flatMap(child => {
    if (child.type === 'text' && typeof child.value === 'string') return splitTags(child.value);
    inlineMarks(child);
    return [child];
  });
}

/** A callout's title and the rest of its first paragraph: the inline nodes up to the paragraph's first
 *  line break are the title, formatting kept (`[!note] **Important** [[Plan]]`), and the rest is body. */
function splitTitle(inline: MdNode[]): { title: MdNode[]; body: MdNode[] } {
  const title: MdNode[] = [];
  for (let i = 0; i < inline.length; i++) {
    const node = inline[i]!;
    if (node.type === 'break') return { title, body: inline.slice(i + 1) };
    const nl = node.type === 'text' && typeof node.value === 'string' ? node.value.indexOf('\n') : -1;
    if (nl >= 0) {
      if (nl > 0) title.push({ type: 'text', value: node.value!.slice(0, nl) });
      const rest = node.value!.slice(nl + 1);
      return { title, body: [...(rest ? [{ type: 'text', value: rest }] : []), ...inline.slice(i + 1)] };
    }
    title.push(node);
  }
  return { title, body: [] };
}

/** An icon, drawn in the color of the text around it. */
const icon = (paths: readonly string[], className: string): MdNode => ({
  type: 'emphasis', children: [], data: {
    hName: 'svg', hProperties: { className: [className], viewBox: '0 0 24 24', ariaHidden: 'true' },
    hChildren: paths.map(d => ({ type: 'element', tagName: 'path', properties: { d }, children: [] })),
  },
});

/** A blockquote whose first line is `[!kind] Title` becomes a titled callout block; one that folds is a `<details>`. */
function callout(quote: MdNode): void {
  const first = quote.children?.[0];
  const lead = first?.type === 'paragraph' ? first.children?.[0] : undefined;
  if (!first?.children || lead?.type !== 'text' || typeof lead.value !== 'string') return;
  const m = CALLOUT_RE.exec(lead.value);
  if (!m) return;
  const kind = (m[1] ?? 'note').toLowerCase();
  const rest = lead.value.slice(m[0].length);
  const { title, body } = splitTitle([...(rest ? [{ ...lead, value: rest }] : []), ...first.children.slice(1)]);
  const end = title[title.length - 1];
  if (end?.type === 'text' && typeof end.value === 'string') end.value = end.value.trimEnd();
  const blank = title.every(node => node.type === 'text' && !node.value?.trim());
  if (body.length > 0) first.children = body;
  else quote.children!.shift();
  const look = calloutLook(kind), folds = m[2] !== '' && quote.children!.length > 0;
  quote.data = { ...quote.data, hName: folds ? 'details' : 'div',
    hProperties: { className: ['vm-callout', `vm-callout-${kind}`, `is-${look.color}`], dataCallout: kind, ...(folds && m[2] === '+' ? { open: true } : {}) } };
  const name = element('span', 'vm-callout-name', blank ? [{ type: 'text', value: kind.charAt(0).toUpperCase() + kind.slice(1).replace(/-/g, ' ') }] : title);
  quote.children!.unshift({ type: 'paragraph', data: { hName: folds ? 'summary' : 'div', hProperties: { className: ['vm-callout-title'] } },
    children: [icon(look.icon, 'vm-callout-icon'), name, ...(folds ? [icon(FOLDS, 'vm-callout-fold')] : [])] });
}

function callouts(node: MdNode): void {
  for (const child of node.children ?? []) {
    callouts(child);
    if (child.type === 'blockquote') callout(child);
  }
}

/** Obsidian's callouts, highlights and tags, after GFM has parsed the text. */
const remarkObsidian: Plugin = () => (tree: unknown) => {
  const root = tree as MdNode;
  callouts(root);
  inlineMarks(root);
};

/** A paragraph in which lines are embeds and nothing else, as the text between them and the embeds. */
function linesOf(paragraph: MdNode): MdNode[] {
  const out: MdNode[] = [], rest = [...paragraph.children!];
  let text: MdNode[] = [];
  const flush = (): void => { if (text.some(one => one.type !== 'text' || one.value!.trim() !== '')) out.push({ ...paragraph, children: text }); text = []; };
  rest.forEach((child, i) => {
    const embed = child.type === 'link' ? parseVaultEmbed(child.url ?? '') : null, before = rest[i - 1], after = rest[i + 1];
    const alone = embed !== null && (!before || before.type === 'break' || (before.type === 'text' && /\n[ \t]*$/.test(before.value!)))
      && (!after || after.type === 'break' || (after.type === 'text' && /^[ \t]*\n/.test(after.value!)));
    if (!alone) { text.push(child); return; }
    while (text[text.length - 1]?.type === 'break') text.pop();
    flush();
    out.push({ type: 'paragraph', children: [], data: { hName: EMBED_TAG, hProperties: { title: embed.title, part: embed.part } } });
  });
  while (text[0]?.type === 'break') text.shift();
  flush();
  return out;
}

const EMBED_TAG = 'vault-embed';

function embedLines(node: MdNode): void {
  if (!node.children) return;
  node.children = node.children.flatMap(child => {
    if (child.type === 'paragraph') return linesOf(child);
    embedLines(child);
    return [child];
  });
}

const remarkEmbeds: Plugin = () => (tree: unknown) => embedLines(tree as MdNode);

const REMARK_PLUGINS = [remarkGfm, remarkObsidian], WITH_EMBEDS = [...REMARK_PLUGINS, remarkEmbeds];

/** The few fields of a hast node that `codeOf` reads. */
interface HtmlNode { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: readonly HtmlNode[] }

/** What a `<pre>` holds: its text, and the language its fence names. */
function codeOf(pre: HtmlNode | undefined): VaultCode | null {
  const code = pre?.children?.[0];
  if (code?.tagName !== 'code') return null;
  const names = code.properties?.className;
  const language = Array.isArray(names) ? names.map(String).find(name => name.startsWith('language-'))?.slice('language-'.length) : undefined;
  return { language: language?.toLowerCase() ?? '', text: (code.children ?? []).map(child => child.value ?? '').join('').replace(/\n$/, '') };
}

/** A block of code, drawn by the host if it does. One component for all: one made at each drawing would be another each
 *  time, and code already read would lose its selection and colors while an answer is still coming in. */
function Code({ node, children }: ComponentProps<'pre'> & { node?: HtmlNode }) {
  const render = useRenderVaultCode(), code = render && codeOf(node), drawn = code && render?.(code);
  return <>{drawn ?? <pre>{children}</pre>}</>;
}

/** An embedded node, drawn by the host. One component for all, as `Code` is. */
function Embed({ title, part }: VaultEmbed) {
  return <>{useVaultEmbeds()?.render({ title, part: part ?? '' })}</>;
}

const TickContext = createContext<((box: HTMLInputElement) => void) | null>(null);

/** The box of a task. One of its own rather than made at each drawing, which would take the focus from it. */
function TaskBox({ node: _node, ...box }: ComponentProps<'input'> & { node?: unknown }) {
  const tick = useContext(TickContext);
  if (box.type !== 'checkbox' || !tick) return <input {...box} />;
  return <input {...box} disabled={false} aria-label={box.checked ? 'Done' : 'To do'} onChange={event => tick(event.currentTarget)} />;
}

/** Preserve the internal vault:// scheme (parsed into a preview button below);
 *  sanitize every other URL via react-markdown's default (strips javascript:/data:/etc.). */
function safeUrlTransform(url: string): string {
  return url.startsWith('vault://') ? url : defaultUrlTransform(url);
}

/** Markdown as the vault writes it. `className` wraps it in a div, for a host's own styling. */
export function VaultMarkdown({ text, onOpenPreview, onOpenHeading, className, renderImage, onTick }: {
  text: string;
  onOpenPreview?: (ref: PreviewRef) => void;
  /** Goes to a heading of this same text, for `[[#Heading]]`. Without it, such a link is plain text. */
  onOpenHeading?: (heading: string) => void;
  className?: string;
  /** How a host shows `![alt](src)`, whose `src` is an address or a path in the vault. Without it, a plain image. */
  renderImage?: (image: { src: string; alt: string }) => ReactNode;
  /** A task's box was pressed. Without it, boxes only show how the tasks stand. */
  onTick?: (box: HTMLInputElement) => void;
}) {
  const renderLink = useRenderVaultLink(), embeds = useVaultEmbeds();
  const rendered = (
    <Markdown
      remarkPlugins={embeds ? WITH_EMBEDS : REMARK_PLUGINS}
      urlTransform={safeUrlTransform}
      components={{
        input: TaskBox,
        pre: Code,
        ...(embeds ? { [EMBED_TAG]: Embed } : {}),
        ...(renderImage ? { img: ({ src, alt }) => <>{renderImage({ src: typeof src === 'string' ? src : '', alt: alt ?? '' })}</> } : {}),
        a: ({ href, title: size, children }) => {
          const title = parseVaultHref(href ?? ''), heading = parseVaultHeading(href ?? '');
          if (title === '') {
            return heading !== null && onOpenHeading ? <button type="button" className="wl-ref" onClick={() => onOpenHeading(heading)}>{children}</button> : <>{children}</>;
          }
          if (title && onOpenPreview) {
            const open = () => onOpenPreview({ title, ...(heading === null ? {} : { heading }) });
            const element = <button type="button" className="wl-ref" onClick={open}>{children}</button>;
            return renderLink ? renderLink({ title, label: children, ...(size ? { size } : {}), open, element }) : element;
          }
          // A link within the text (a footnote and its way back) stays in the page.
          if (href?.startsWith('#')) return <a href={href}>{children}</a>;
          return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
        },
      }}
    >
      {wikilinksToMarkdownLinks(withoutComments(text), embeds?.takes)}
    </Markdown>
  );
  return <TickContext.Provider value={onTick ?? null}>{className === undefined ? rendered : <div className={className}>{rendered}</div>}</TickContext.Provider>;
}
