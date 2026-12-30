const EMBED_RE = /!\[\[([^\]\n]+)\]\]/g;
const WIKILINK_RE = /\[\[([^\]\n]+)\]\]/g;
const VAULT_PREFIX = 'vault://node/';
/** Fenced code blocks (``` or ~~~) and inline code spans, which may run over lines but not past a
 *  blank line (a paragraph's end): their text is never converted. */
const CODE_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`(?:[^`\n]|\n(?![ \t]*\n))*`)/g;

/** What sits between a wikilink's brackets, as the name written and the alias. In a table the bar between them is `\|`. */
export function splitAlias(inner: string): { written: string; alias: string } {
  const bar = inner.indexOf('|');
  return bar < 0 ? { written: inner.trim(), alias: '' } : { written: inner.slice(0, bar).replace(/\\$/, '').trim(), alias: inner.slice(bar + 1).trim() };
}

/**
 * A wikilink's parts, from what sits between its brackets: the note it opens and the text it shows.
 * `[[Note|the buyer]]` opens Note and shows its alias; `[[Note#Section]]` and `[[Note#^block]]` open
 * Note and show "Note" (#637: the alias was shown as part of the title, and so was the heading).
 * A link to a heading of the same note (`[[#Section]]`) opens nothing: its target is empty.
 */
export function wikilinkParts(inner: string): { target: string; text: string } {
  const { written, alias } = splitAlias(inner);
  const hash = written.indexOf('#');
  const target = (hash >= 0 ? written.slice(0, hash) : written).trim();
  return { target, text: alias || target || written.replace(/^#\^?/, '') };
}

/**
 * The heading a link names, as written after the note: `Risks` in `[[Plan#Risks]]`, and `Part#Risks` where the
 * headings above it are named too. Null for a link to a note, or to a block (`#^id`).
 */
export function headingIn(written: string): string | null {
  const hash = written.indexOf('#'), heading = hash < 0 ? '' : written.slice(hash + 1).trim();
  return heading === '' || heading.startsWith('^') ? null : heading;
}

/** Square brackets and backslashes escaped, so a link's text can't end the link. */
const linkText = (text: string): string => text.replace(/[[\]\\]/g, c => `\\${c}`);

const inUrl = (text: string): string => encodeURIComponent(text).replace(/[()]/g, c => (c === '(' ? '%28' : '%29'));

/** What marks the link of an embed that the host shows itself; the part of the node follows it. No title has a bare `?` here. */
const EMBED_MARK = '?embed=';

function toLink(inner: string, embed: boolean, shows?: (title: string) => boolean): string {
  const { target, text } = wikilinkParts(inner);
  const heading = embed ? null : headingIn(splitAlias(inner).written);
  if (!target && heading === null) return linkText(text);
  if (embed && shows?.(target)) {
    const { written } = splitAlias(inner), hash = written.indexOf('#');
    return `[${linkText(text)}](${VAULT_PREFIX}${encodeURIComponent(target)}${EMBED_MARK}${hash < 0 ? '' : inUrl(written.slice(hash + 1).trim())})`;
  }
  // An embed shows its file: with include_embeds off nothing is inlined, so it is a link to the file.
  const shown = embed ? target.replace(/^.*\//, '') : text;
  // `![[picture.png|300]]` says how wide to show it: for a host that shows it, as the link's title.
  const size = embed ? /(?:^|\|)\s*(\d{1,4}(?:x\d{1,4})?)$/.exec(splitAlias(inner).alias)?.[1] : undefined;
  return `[${linkText(shown)}](${VAULT_PREFIX}${encodeURIComponent(target)}${heading === null ? '' : `#${inUrl(heading)}`}${size ? ` "${size}"` : ''})`;
}

/** Convert [[Title]] into a markdown link with a custom vault:// scheme so react-markdown renders an <a>:
 *  aliases and headings as `wikilinkParts` reads them, and an embed (`![[file]]`) as a link to its file,
 *  never as an image. Code spans and fenced code blocks are left untouched: only plain-text segments
 *  are converted. An embed whose name `shows` takes is marked for `parseVaultEmbed`. */
export function wikilinksToMarkdownLinks(text: string, shows?: (title: string) => boolean): string {
  return text.split(CODE_RE)
    .map((seg, i) => (i % 2 === 1 ? seg : seg
      .replace(EMBED_RE, (_m, inner: string) => toLink(inner, true, shows))
      .replace(WIKILINK_RE, (_m, inner: string) => toLink(inner, false))))
    .join('');
}

/** Decode a vault://node/<title> href back to its title, or null if it isn't one. Empty for a heading of the same text. */
export function parseVaultHref(href: string): string | null {
  if (typeof href !== 'string' || !href.startsWith(VAULT_PREFIX)) return null;
  try { return decodeURIComponent(href.slice(VAULT_PREFIX.length).split(/[?#]/)[0]!); } catch { return null; }
}

/** The heading such an href names, or null. */
export function parseVaultHeading(href: string): string | null {
  const hash = href.startsWith(VAULT_PREFIX) ? href.indexOf('#') : -1;
  try { return hash < 0 ? null : decodeURIComponent(href.slice(hash + 1)); } catch { return null; }
}

/** The node such an href embeds, and the part of it; null for a plain link. */
export function parseVaultEmbed(href: string): { title: string; part: string } | null {
  const at = href.startsWith(VAULT_PREFIX) ? href.indexOf(EMBED_MARK) : -1;
  if (at < 0) return null;
  try { return { title: decodeURIComponent(href.slice(VAULT_PREFIX.length, at)), part: decodeURIComponent(href.slice(at + EMBED_MARK.length)) }; } catch { return null; }
}

/** A snippet's links as they read in a note: `[[Plan|the plan]]` is "the plan". A snippet is cut anywhere,
 *  so a bracket without its other half goes too. */
export const withoutLinkBrackets = (text: string): string =>
  text.replace(/!?\[\[(?:[^[\]|]*\|)?([^[\]]*)\]\]/g, '$1').replace(/!?\[\[|\]\]/g, '');
