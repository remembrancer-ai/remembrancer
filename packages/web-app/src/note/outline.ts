export interface Heading { level: number; text: string; /** 1-based. */ line: number }

/** A note's headings, leaving out what only looks like one in a code block. */
export function outlineOf(text: string): Heading[] {
  const found: Heading[] = [];
  let fence: string | null = null;
  text.split('\n').forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== null) { if (mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark) fence = null; return; }
    if (mark) { fence = mark; return; }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*$/.exec(line);
    if (heading) found.push({ level: heading[1]!.length, text: heading[2]!.replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/[*_`~=]{1,3}(\S(?:.*?\S)?)[*_`~=]{1,3}/g, '$1'), line: i + 1 });
  });
  return found;
}

export const wordCount = (text: string): number => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
