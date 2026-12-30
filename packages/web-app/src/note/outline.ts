export interface Heading { level: number; text: string; /** As it is written, with its marks. */ written: string; /** 1-based. */ line: number }

/** A note's headings, leaving out what only looks like one in a code block. */
export function outlineOf(text: string): Heading[] {
  const found: Heading[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) { if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null; return; }
    if (mark) { fence = mark; return; }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line);
    if (heading) found.push({ level: heading[1]!.length, written: heading[2]!, text: heading[2]!.replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/[*_`~=]{1,3}(\S(?:.*?\S)?)[*_`~=]{1,3}/g, '$1'), line: i + 1 });
  });
  return found;
}

/** What a link to a heading says after the `#`, as Obsidian writes it: without what ends a link or starts another part of it, and without the marks of code, in which no link is read. */
export const headingLink = (written: string): string => written.replace(/[:#|^\\`[\]]|%%/g, ' ').replace(/\s+/g, ' ').trim();

/** Headings as they are compared, as Obsidian does: by their words, whatever stands between them. */
const plain = (heading: string): string => heading.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** Which heading a link names: the first of that name or, with headings above it named too (`Part#Risks`), the first under those. -1 for none. */
export function headingNamed(headings: readonly Heading[], named: string): number {
  const parts = named.split('#').map(plain).filter(Boolean);
  const under = (from: number, level: number, at: number): number => {
    for (let i = from; i < headings.length && headings[i]!.level > level; i++) {
      if (plain(headings[i]!.written) !== parts[at]) continue;
      const found = at === parts.length - 1 ? i : under(i + 1, headings[i]!.level, at + 1);
      if (found !== -1) return found;
    }
    return -1;
  };
  return parts.length === 0 ? -1 : under(0, 0, 0);
}

export const wordCount = (text: string): number => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
