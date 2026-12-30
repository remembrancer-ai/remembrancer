import { describe, expect, it } from 'vitest';
import { newText } from '../../src/merge/new-text.js';

const added = (held: string, body: string): string | null => newText(held, body)?.text ?? null;

describe('newText (#985)', () => {
  const article = '# Rowing\n\ntags: #boats\n\nLong ago, people rowed.\n\n- oars\n- a boat\n\n| a | b |\n| - | - |\n| 1 | 2 |\n';

  it('gives one line for a copy that differs by its tag line', () => {
    expect(newText(article, article.replace('#boats', '#sport'))).toEqual({ text: 'tags: #sport', lines: 1, whole: false });
  });

  it('gives a changed title and source link, and nothing else', () => {
    const recipe = '# Lentil soup\n\nSource: https://food.example/soup#print\n\n## Steps\n\n1. Soften the onions.\n2. Add the stock.\n';
    expect(newText(recipe, recipe.replace('Lentil soup', 'Lentil Soup').replace('#print', '')))
      .toEqual({ text: '# Lentil Soup\n\nSource: https://food.example/soup', lines: 2, whole: false });
  });

  it('gives nothing for the same blocks in another order, other bullets, line endings or trailing spaces', () => {
    expect(newText('One.\n\nTwo.\n\n- a\n- b', '* b\n* a\n\nTwo.  \r\n\r\nOne.\r\n')).toBeNull();
    expect(newText('One.\n\n---\n\nTwo.', 'Two.\n\n***\n\nOne.')).toBeNull();
    expect(newText('Anything', ' \n')).toBeNull();
  });

  it('gives a text with nothing in common whole, as written', () => {
    const other = 'Roses are red,  \nviolets are blue.\n\n---\n\n    code';
    expect(newText('First verse.\n\n---', `\n${other}\n`)).toEqual({ text: other, lines: 4, whole: true });
    expect(newText('', 'All of it.')).toEqual({ text: 'All of it.', lines: 1, whole: true });
  });

  it('never cuts a table, a code block or an item with what is under it', () => {
    expect(added(article, article.replace('| 1 | 2 |', '| 1 | 2 |\n| 1 | 3 |'))).toBe('| a | b |\n| - | - |\n| 1 | 2 |\n| 1 | 3 |');
    const code = 'Run:\n\n```sh\nmake\n\nmake test\n```';
    expect(added(code, code.replace('make test', 'make check'))).toBe('Run:\n\n```sh\nmake\n\nmake check\n```');
    expect(added('- a\n  - x\n- b', '- a\n  - x\n  - y\n- b\n- c')).toBe('- a\n  - x\n  - y\n- c');
    expect(added('- [ ] call\n- [ ] write', '- [x] call\n- [ ] write')).toBe('- [x] call');
  });

  it('takes the same words under another heading, or after another leading line, for something else (Codex, #993)', () => {
    const held = '## Approved\n\nYes.\n\n## Paid\n\nNo.';
    expect(added(held, '## Approved\n\nNo.\n\n## Paid\n\nYes.')).toBe('## Approved\n\nNo.\n\n## Paid\n\nYes.');
    expect(added(held, '## Approved\n\nYes.\n\n## Shipped\n\nNo.')).toBe('## Shipped\n\nNo.');
    expect(added(held, '## Paid\n\nNo.\n\n## Approved\n\nYes.')).toBeNull();
    // By every heading above it, not the nearest only.
    const years = '## 2025\n\n### Paid\n\nYes.\n\n## 2026\n\n### Paid\n\nNo.';
    expect(added(years, years.replace('No.', 'Yes.'))).toBe('## 2026\n\n### Paid\n\nYes.');
    expect(added('Attending:\n\n- Ann\n\nAbsent:\n\n- Bob', 'Attending:\n\n- Bob\n\nAbsent:\n\n- Ann')).toBe('Attending:\n\n- Bob\n\nAbsent:\n\n- Ann');
    expect(added('**Paid**\n\nYes.\n\n**Sent**\n\nNo.', '**Paid**\n\nYes.\n\n**Sent**\n\nYes.')).toBe('**Sent**\n\nYes.');
  });

  it('takes a numbered list whole, since its order says something (Codex, #993)', () => {
    expect(added('Do:\n\n1. Cut the power.\n2. Open the case.\n\nDone.', 'Do:\n\n1. Open the case.\n2. Cut the power.\n\nDone.')).toBe('Do:\n\n1. Open the case.\n2. Cut the power.');
  });

  it('reads any number of leading lines in a row (Codex, #993)', () => {
    const long = Array.from({ length: 2000 }, (_, i) => `Label ${i}:`).join('\n\n');
    expect(newText(long, `${long}\n\n- one`)).toMatchObject({ lines: 1, whole: false });
    const years = '2025:\n\nPaid:\n\n- yes\n\n2026:\n\nPaid:\n\n- no';
    expect(added(years, years.replace('no', 'yes'))).toBe('2026:\n\nPaid:\n\n- yes');
  });

  it('takes a heading of the first level for the title only where the text opens with it', () => {
    expect(added('Open.\n\n# Done\n\nPaint.', 'Paint.\n\n# Done\n\nOpen.')).toBe('Paint.\n\n# Done\n\nOpen.');
    expect(added('# Boats\n\nPaint.\n\n# Done', '# Boat\n\nPaint.\n\n# Done')).toBe('# Boat\n\nPaint.');
  });

  it('counts a repeated block', () => {
    expect(added('A.\n\nB.', 'A.\n\nA.')).toBe('A.');
    expect(added('A.\n\nA.', 'A.\n\nA.\n\nB.')).toBe('B.');
  });

  it('knows what an earlier merge added', () => {
    const held = '# Soup\n\nOne.\n\n## Merged from Soup 1\n\n# Soups\n\nTwo.\n\n## Steps\n\nStir.';
    expect(newText(held, '# Soups\n\nTwo.\n\n## Steps\n\nStir.')).toBeNull();
    expect(added(held, '# Soup\n\nTwo.\n\nThree.')).toBe('Three.');
  });

  it('puts each new block under its own heading, once', () => {
    const held = '## One\n\na\n\n## Two\n\nb';
    expect(added(held, '## One\n\na\n\nc\n\nd\n\n## Two\n\nb\n\ne')).toBe('## One\n\nc\n\nd\n\n## Two\n\ne');
  });

  it('keeps a block id with the block it names', () => {
    expect(added('- a\n- b', '- a\n- b\n\n^list')).toBe('- a\n- b\n\n^list');
  });

  it('keeps a formula, a comment or an HTML element whole around what changed in it (Codex, #993)', () => {
    for (const [open, close] of [['$$', '$$'], ['%%', '%%'], ['<details>', '</details>'], ['<!-- a', '-->']]) {
      const held = `Before.\n\n${open}\n\nx + 1\n\n${close}\n\nAfter.`;
      expect(newText(held, held)).toBeNull();
      expect(added(held, held.replace('x + 1', 'x + 2'))).toBe(`${open}\n\nx + 2\n\n${close}`);
      expect(added(held, held.replace('After.', 'Later.'))).toBe('Later.');
    }
  });

  it('reads a long text once, also when something in it never ends', () => {
    const long = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} costs 5$$ or <b>more.`).join('\n\n');
    const began = performance.now();
    expect(newText(long, `${long}\n\nOne more.`)?.whole).toBe(true);
    expect(newText(`<div>\n\n${long}`, `<div>\n\n${long}\n\nOne more.`)?.whole).toBe(true);
    expect(performance.now() - began).toBeLessThan(5000);
  });

  it('adds the whole text when something in it never ends, but not for code or a bare link', () => {
    expect(newText('A.\n\nB.', 'A.\n\n%%\n\nhidden')).toEqual({ text: 'A.\n\n%%\n\nhidden', lines: 3, whole: true });
    expect(added('A.\n\nB.', 'A.\n\n```sh\necho $$ <b>\n```')).toBe('```sh\necho $$ <b>\n```');
    expect(added('A.\n\nB.', 'A.\n\nThe `$$` sign at <https://food.example/>.<br>')).toBe('The `$$` sign at <https://food.example/>.<br>');
  });
});
