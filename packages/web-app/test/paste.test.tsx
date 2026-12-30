import { createRef, type RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { undo } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import { MarkdownEditor } from '../src/note/editor.js';
import { markdownOf } from '../src/note/paste.js';

Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
afterEach(cleanup);

describe('what is copied from a page', () => {
  it.each([
    ['words, links and headings', '<meta charset="utf-8"><h2>What we <em>sell</em></h2><p>Tents, and <b>big </b>ones. See <a href="https://acme.example/a_(b)">the list</a>.</p>', '## What we *sell*\n\nTents, and **big** ones. See [the list](https://acme.example/a_(b)).'],
    ['a list in a list', '<ul><li><p>One</p><ul><li>Under</li></ul></li><li>Two</li></ul>', '- One\n  - Under\n- Two'],
    ['a list numbered from 3, with a second paragraph', '<ol start="3"><li><p>Three</p><p>more</p></li><li>Four</li></ol>', '3. Three\n\n   more\n4. Four'],
    ['a list that says the numbers of its items', '<ol><li value="3">Three</li><li>Four</li><li value="9">Nine</li></ol>', '3. Three\n4. Four\n9. Nine'],
    ['tasks', '<ul><li class="task-list-item"><input type="checkbox" checked> Done</li><li><input type="checkbox">Open</li></ul>', '- [x] Done\n- [ ] Open'],
    ['code with its language', '<div class="highlight highlight-source-ts"><pre>const a = <span>1</span>;\nif (a) go();\n</pre></div><p>and <code>a_b</code></p>', '```ts\nconst a = 1;\nif (a) go();\n```\n\nand `a_b`'],
    ['all the code of a block', '<pre><code>const a = 1;</code>\n<code>const b = 2;</code></pre><pre><code>one</code><code>two</code></pre>', '```\nconst a = 1;\nconst b = 2;\n```\n\n```\none\ntwo\n```'],
    ['code without the title bar and button beside it', '<pre><div><span>python</span><button>Copy</button></div><div><code class="language-python">print(1)</code></div></pre><pre><code>a</code><button>Copy</button></pre>', '```python\nprint(1)\n```\n\n```\na\n```'],
    ['code with fences in it', '<pre><code class="language-md">```\nx\n```</code></pre>', '````md\n```\nx\n```\n````'],
    ['code in an item, as it is', '<ol><li><p>Do:</p><pre><code>a:\n\n- b</code></pre></li></ol>', '1. Do:\n\n   ```\n   a:\n\n   - b\n   ```'],
    ['a table', '<table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody><tr><td>Tent</td><td>3|4</td></tr><tr><td colspan="2"><p>None</p><p>left</p></td></tr></tbody></table>', '| Name | Size |\n| --- | --- |\n| Tent | 3\\|4 |\n| None left |  |'],
    ['the title of a table', '<table><caption>In <b>EUR</b></caption><tr><td>A</td><td>1</td></tr></table>', 'In **EUR**\n\n| A | 1 |\n| --- | --- |'],
    ['cells over several rows, to the end of their part too', '<table><thead><tr><th rowspan="5">R</th><th>S</th></tr></thead><tbody><tr><td rowspan="0">a</td><td>1</td></tr><tr><td>2</td></tr></tbody></table>', '| R | S |\n| --- | --- |\n| a | 1 |\n|  | 2 |'],
    ['a quote, a line break and a line', '<blockquote><p>One<br>two</p></blockquote><hr><p>End</p>', '> One  \n> two\n\n---\n\nEnd'],
    ['lines across around it', '<hr><p>a</p><hr><p>b</p><hr>', 'a\n\n---\n\nb'],
    ['struck and marked', '<p><del>old</del> <mark>new</mark></p>', '~~old~~ ==new=='],
    ['a picture on the web, and none that is only in the page', '<p><img src="https://acme.example/t.png" alt="A [big] tent"><img src="data:image/png;base64,AAAA"><img src="https://acme.example/dot.gif" width="1"></p>', '![A  big  tent](https://acme.example/t.png)'],
    ['a link that is its address', '<a href="https://acme.example/">https://acme.example</a>', 'https://acme.example/'],
    ['a link with brackets in its words', '<a href="https://acme.example/x">Read ] this [1] <code>a[0]</code></a>', '[Read \\] this \\[1\\] `a[0]`](https://acme.example/x)'],
    ['a picture that is a link', '<a href="https://acme.example/x"><img src="https://acme.example/t.png" alt="Tent"></a>', '[![Tent](https://acme.example/t.png)](https://acme.example/x)'],
    ['a card that is all one link', '<a href="https://acme.example/x"><h3>Tents</h3><p>From 3 to 9</p></a>', '[Tents From 3 to 9](https://acme.example/x)'],
    ['links that lead nowhere outside the page', '<h2>Risks<a class="anchor" href="https://acme.example/#risks"><svg></svg></a></h2><p><a href="javascript:void(0)">Show</a> it</p>', '## Risks\n\nShow it'],
    ['a link in Obsidian', '<p>See <a data-href="Acme#Risks" href="Acme#Risks" class="internal-link">the risks</a> of <a data-href="Acme" class="internal-link">Acme</a></p>', 'See [[Acme#Risks|the risks]] of [[Acme]]'],
    ['a link in Obsidian alone', '<a data-href="Acme" class="internal-link">Acme</a>', '[[Acme]]'],
    ['only what would be Markdown is escaped', '<p><b>Note</b> snake_case, 2 * 3, [1], *not this*, _nor_ this, [[Acme]] and C:\\temp</p>', '**Note** snake_case, 2 * 3, [1], \\*not this\\*, \\_nor\\_ this, \\[[Acme]] and C:\\temp'],
    ['text that starts as a list would', '<h3>1. First</h3><p>1. First</p><p>- not one</p><p># nor this</p>', '### 1\\. First\n\n1\\. First\n\n\\- not one\n\n\\# nor this'],
    ['Google Docs', '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><h1 dir="ltr"><span style="font-weight:400">Plan</span></h1><p><span style="font-weight:400">The </span><span style="font-weight:700">big</span><span style="font-weight:700;font-style:italic"> one</span></p><ul><li aria-level="1"><p><span style="font-weight:400">One</span></p></li><ul><li aria-level="2"><p><span>Under</span></p></li></ul><li><p><span>Two</span></p></li></ul></b>', '# Plan\n\nThe **big *one***\n\n- One\n  - Under\n- Two'],
    ['a mail laid out by tables', '<table role="presentation"><tr><td><table><tr><td><p>Hi Dana,</p><p>it is <b>on</b>.</p></td></tr></table></td></tr></table>', 'Hi Dana,\n\nit is **on**.'],
    ['the number of a footnote', '<p>Leeks.<sup><a href="https://acme.example/#n1"><span>[</span>1<span>]</span></a></sup></p>', 'Leeks.[\\[1\\]](https://acme.example/#n1)'],
    ['a mail with empty lines and breaks', '<div>Hi,<div><br></div><div>See <b>this</b>.<br></div><span>One<br></span>two<br><br>Avery</div>', 'Hi,\n\nSee **this**.\n\nOne  \ntwo\n\nAvery'],
    ['a quote in an item', '<ul><li>a<blockquote><p>b</p><p>c</p></blockquote></li></ul>', '- a\n\n  > b\n  >\n  > c'],
    ['cells of a spreadsheet', '<google-sheets-html-origin><style>td{}</style><table><colgroup><col></colgroup><tbody><tr><td>A</td><td>B</td></tr><tr><td>1</td><td></td></tr></tbody></table>', '| A | B |\n| --- | --- |\n| 1 |  |'],
  ])('%s', (_what, html, markdown) => { expect(markdownOf(html)).toBe(markdown); });

  it('is the plain text where a page has no more to say', () => {
    expect(markdownOf('<meta charset="utf-8"><div><span style="color:#111">[[Acme]] and *this*</span></div>')).toBeNull();
    // One cell is its text.
    expect(markdownOf('<table><tr><td>42</td></tr></table>')).toBeNull();
    expect(markdownOf('<p><img src="data:image/png;base64,AAAA"></p>')).toBeNull();
  });
});

/** Pastes where `|` is, or over what is between two of them. */
function paste(marked: string, data: Record<string, string>, { plain = false, files = [] as File[], shift = false } = {}) {
  const handle = createRef<EditorView>() as RefObject<EditorView | null>, onFiles = vi.fn(async () => null);
  const [before, over, after] = marked.split('|'), whole = after === undefined ? `${before}${over}` : `${before}${over}${after}`;
  render(<MarkdownEditor id="n1" path="Notes/One.md" text={whole} plain={plain} handle={handle} onType={() => {}} onSave={() => {}} findLinks={async () => []} findHeadings={async () => []} onFiles={onFiles} onOpenLink={() => {}} />);
  const view = handle.current!;
  view.dispatch({ selection: { anchor: before!.length, head: before!.length + (after === undefined ? 0 : over!.length) } });
  fireEvent.keyDown(view.contentDOM, { key: shift ? 'V' : 'v', ctrlKey: true, shiftKey: shift });
  fireEvent.paste(view.contentDOM, { clipboardData: { types: Object.keys(data), files, getData: (type: string) => data[type] ?? '' } });
  const { doc, selection } = view.state;
  return { view, onFiles, text: `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}` };
}
const LIST = { 'text/html': '<ul><li>One</li><li>Two<ul><li>Under</li></ul></li></ul>', 'text/plain': 'One\nTwo\nUnder' };
const PAGE = { 'text/html': '<h2>Tents</h2><p>Big <b>ones</b></p>', 'text/plain': 'Tents\nBig ones' };

describe('where it is pasted', () => {
  it.each([
    ['at the start of an empty line', '|', PAGE, '## Tents\n\nBig **ones**|'],
    ['in the middle of a line', 'See |here', PAGE, 'See \n\n## Tents\n\nBig **ones**|here'],
    ['a title alone, in the middle of a line', 'See | now', { 'text/html': '<h2>Tents</h2>', 'text/plain': 'Tents' }, 'See Tents| now'],
    ['a title over a title', '## |', { 'text/html': '<h1>Tents</h1>', 'text/plain': 'Tents' }, '## Tents|'],
    ['a list in an empty item', '- Zero\n  - |', LIST, '- Zero\n  - One\n  - Two\n    - Under|'],
    ['a list after the text of an item', '- Zero|\n- Last', LIST, '- Zero\n  - One\n  - Two\n    - Under|\n- Last'],
    ['a list under tabs', '- Zero\n\t- |', LIST, '- Zero\n\t- One\n\t- Two\n\t  - Under|'],
    ['paragraphs in an item', '1. |', { 'text/html': '<p>One</p><p><b>Two</b></p>', 'text/plain': 'One\n\nTwo' }, '1. One\n\n   **Two**|'],
    ['paragraphs in a quote', '> |', { 'text/html': '<p>One</p><p><b>Two</b></p>', 'text/plain': 'One\n\nTwo' }, '> One\n>\n> **Two**|'],
    ['a list from 3 right under a text', 'Above\n|', { 'text/html': '<ol start="3"><li>Three</li><li>Four</li></ol>', 'text/plain': 'Three\nFour' }, 'Above\n\n3. Three\n4. Four|'],
    ['one item from 3 there', 'Above\n|', { 'text/html': '<ol start="3"><li>Three</li></ol>', 'text/plain': 'Three' }, 'Above\n\n3. Three|'],
    ['a list from 3 in an item with text', '- Zero|', { 'text/html': '<ol start="3"><li>Three</li><li>Four</li></ol>', 'text/plain': 'Three\nFour' }, '- Zero\n\n  3. Three\n  4. Four|'],
    ['a list right under a text', 'Above\n|', LIST, 'Above\n- One\n- Two\n  - Under|'],
    ['a title under a text in a quote', '> Above\n> |', { 'text/html': '<h2>A</h2><p>b</p>', 'text/plain': 'A\nb' }, '> Above\n> \n> ## A\n>\n> b|'],
    ['paragraphs in a quote in an item', '- > |', { 'text/html': '<p>One</p><p><b>Two</b></p>', 'text/plain': 'One\n\nTwo' }, '- > One\n  >\n  > **Two**|'],
    ['a list in an item of a quote', '> - Zero\n>   - |', LIST, '> - Zero\n>   - One\n>   - Two\n>     - Under|'],
    ['a list in a quote in an item', '1. > |', LIST, '1. > - One\n   > - Two\n   >   - Under|'],
    ['a table in an empty task', '- [ ] |', { 'text/html': '<table><tr><td>A</td><td>B</td></tr></table><p>c</p>', 'text/plain': 'A\tB' }, '- [ ] \n\n  | A | B |\n  | --- | --- |\n\n  c¦'],
    ['a list from 3 in an empty item under a text', '- Zero\n  - |', { 'text/html': '<ol start="3"><li>Three</li><li>Four</li></ol>', 'text/plain': 'Three\nFour' }, '- Zero\n  \n  3. Three\n  4. Four|'],
    ['a quote of one line above a text', '|\nBelow', { 'text/html': '<blockquote>Quote</blockquote>', 'text/plain': 'Quote' }, '> Quote\n|\nBelow'],
    ['one item above a text', '- |\nBelow', { 'text/html': '<ul><li>One</li></ul>', 'text/plain': 'One' }, '- One\n|\nBelow'],
    ['a title above a text', '|\nBelow', { 'text/html': '<h2>Tents</h2>', 'text/plain': 'Tents' }, '## Tents|\nBelow'],
    ['a title before a text', '|here', { 'text/html': '<h2>Tents</h2>', 'text/plain': 'Tents' }, '## Tents\n\n|here'],
    ['a table between two lines of text', 'Above\n|\nBelow', { 'text/html': '<table><tr><td>A</td><td>B</td></tr></table>', 'text/plain': 'A\tB' }, 'Above\n\n| A | B |\n| --- | --- |\n¦\nBelow'],
  ])('%s', (_what, marked, data, result) => {
    // The bars of a table are bars: `¦` is where the cursor is, there.
    const { text } = paste(marked, data);
    expect(result.includes('¦') ? text.replace(/\n\|\nBelow/, '\n¦\nBelow').replace(/\|$/, '¦') : text).toBe(result);
  });

  it('is one step to undo', () => {
    const { view } = paste('See |here', PAGE);
    undo(view);
    expect(view.state.doc.toString()).toBe('See here');
  });

  it.each([
    ['code', '```\n|\n```'], ['code that isn’t closed yet', '```\n|'], ['code in a line', 'a `b|c` d'],
  ])('is plain text in %s', (_what, marked) => {
    const { text } = paste(marked, { 'text/html': '<b>x</b>', 'text/plain': 'x' });
    expect(text).toBe(marked.replace('|', 'x|'));
  });

  it('is plain text in the Markdown view, and from a code editor', () => {
    expect(paste('|', { 'text/html': '<b>x</b>', 'text/plain': 'x' }, { plain: true }).text).toBe('x|');
    cleanup();
    expect(paste('|', { 'text/html': '<b>x</b>', 'text/plain': 'x', 'vscode-editor-data': '{}' }).text).toBe('x|');
  });

  it('takes the text of what is copied as a picture too, and a picture that is all there is', () => {
    const files = [new File(['x'], 'image.png', { type: 'image/png' })];
    const cells = paste('|', { 'text/html': '<table><tr><td>A</td><td>B</td></tr></table>', 'text/plain': 'A\tB' }, { files });
    expect(cells.onFiles).not.toHaveBeenCalled();
    expect(cells.view.state.doc.toString()).toBe('| A | B |\n| --- | --- |');
    cleanup();
    const picture = paste('|', { 'text/html': '<img src="https://acme.example/t.png" alt="Tent">' }, { files });
    expect(picture.onFiles).toHaveBeenCalledTimes(1);
    expect(picture.view.state.doc.toString()).toBe('');
  });
});

describe('an address over words', () => {
  const url = { 'text/plain': 'https://acme.example/tents' };
  it.each([
    ['makes a link of them', 'See |the list| now', url, 'See [the list](https://acme.example/tents)| now'],
    ['leaves the spaces around them', 'See |the list |now', url, 'See [the list](https://acme.example/tents)| now'],
    ['keeps their marks', '|**big** [one]|', url, '[**big** \\[one\\]](https://acme.example/tents)|'],
    ['is written so that it ends where it does', '|x|', { 'text/plain': 'https://acme.example/a)b' }, '[x](https://acme.example/a%29b)|'],
    ['takes the place of another address', '|https://old.example|', url, 'https://acme.example/tents|'],
    ['takes the place of the address of a link', '[x](|old|)', url, '[x](https://acme.example/tents|)'],
    ['takes the place of two lines', '|a\nb|', url, 'https://acme.example/tents|'],
    ['is only one when nothing else was copied', '|a|', { 'text/plain': 'https://acme.example and more' }, 'https://acme.example and more|'],
    ['is text in code', '`a |b| c`', url, '`a https://acme.example/tents| c`'],
  ])('%s', (_what, marked, data, result) => { expect(paste(marked, data).text).toBe(result); });

  it('is only an address without formatting', () => { expect(paste('See |the list| now', url, { shift: true }).text).toBe('See https://acme.example/tents| now'); });
});
