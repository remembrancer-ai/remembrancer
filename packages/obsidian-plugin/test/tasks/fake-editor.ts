import { vi } from 'vitest';

interface Pos { line: number; ch: number }

/** An editor over lines of text, with a cursor or a selection. */
export function fakeEditor(text: string, from: Pos, to: Pos = from) {
  const lines = text.split('\n');
  const editor = {
    lines,
    cursor: to,
    getCursor: (which?: string) => which === 'from' ? from : to,
    getLine: (n: number) => lines[n] ?? '',
    getValue: () => lines.join('\n'),
    posToOffset: ({ line, ch }: Pos) => lines.slice(0, line).reduce((sum, one) => sum + one.length + 1, ch),
    offsetToPos: (offset: number): Pos => {
      const before = lines.join('\n').slice(0, offset).split('\n');
      return { line: before.length - 1, ch: before.at(-1)!.length };
    },
    replaceRange: vi.fn((replacement: string, start: Pos, end: Pos) => {
      const before = lines[start.line]!.slice(0, start.ch);
      const after = lines[end.line]!.slice(end.ch);
      lines.splice(start.line, end.line - start.line + 1, ...`${before}${replacement}${after}`.split('\n'));
    }),
    setCursor: vi.fn((pos: Pos) => { editor.cursor = pos; }),
  };
  return editor;
}
