import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { VaultLinkProvider, VaultMarkdown, type VaultLink } from '../src/index.js';
import { VaultCodeProvider, VaultEmbedProvider, type VaultCode, type VaultEmbed } from '../src/markdown.js';

/** What a callout's title says, without its icons. */
const title = (out: string): string | undefined => /<(?:div|summary) class="vm-callout-title">.*?<span class="vm-callout-name">(.*?)<\/span>(?:<svg.*?<\/svg>)?<\/(?:div|summary)>/.exec(out)?.[1];
const html = (text: string): string => renderToStaticMarkup(createElement(VaultMarkdown, { text, onOpenPreview: () => {} }));

describe('VaultMarkdown: the vault renderer chat and the board share (#637)', () => {
  it('renders a callout as a titled block, its kind as a class, the rest of the quote inside it', () => {
    const out = html('> [!note] Heads up\n> Quote text here');
    expect(out).toContain('<div class="vm-callout vm-callout-note is-blue" data-callout="note">');
    expect(title(out)).toBe('Heads up');
    expect(out).toMatch(/<svg class="vm-callout-icon" viewBox="0 0 24 24" aria-hidden="true"><path d=/);
    expect(out).toContain('Quote text here');
    expect(out).not.toContain('[!note]');
    expect(out).not.toContain('<blockquote>');
  });

  it('titles a callout with no title by its kind, and leaves a plain quote a quote', () => {
    expect(title(html('> [!warning]\n> Careful.'))).toBe('Warning');
    expect(html('> Just a quote.')).toContain('<blockquote>');
  });

  it('keeps a callout title\'s formatting and links, and the next line in the body', () => {
    const out = html('> [!note] **Important** see [[Plan]]\n> Body text.');
    expect(title(out)).toBe('<strong>Important</strong> see <button type="button" class="wl-ref">Plan</button>');
    expect(out).toMatch(/<p>Body text\.<\/p>/);
    expect(title(html('> [!tip] `code` title\n> Body.'))).toBe('<code>code</code> title');
    // A title line in formatting alone, with no body at all, is still a title.
    expect(title(html('> [!info] *Only*'))).toBe('<em>Only</em>');
  });

  it('folds a callout written with - or +, and gives each type its color (#989)', () => {
    const closed = html('> [!note]- Later\n> Body.');
    expect(closed).toMatch(/<details class="vm-callout vm-callout-note is-blue" data-callout="note">\s*<summary class="vm-callout-title">/);
    expect([title(closed), closed.includes('vm-callout-fold')]).toEqual(['Later', true]);
    expect(html('> [!note]+ Now\n> Body.')).toMatch(/<details [^>]*open=""/);
    // With nothing under the title there is nothing to fold.
    expect(html('> [!note]- Alone')).toMatch(/^<div class="vm-callout /);
    expect(['caution', 'DONE', 'cite', 'garden-plan'].map((type) => /vm-callout-\S+ (is-\w+)/.exec(html(`> [!${type}] x`))?.[1])).toEqual(['is-orange', 'is-green', 'is-gray', 'is-blue']);
    expect(title(html('> [!garden-plan]\n> x'))).toBe('Garden plan');
  });

  it('highlights text that has other marks in it, and leaves a comparison alone (#989)', () => {
    expect(html('==**North** bed and [[Plan]]== next')).toContain('<p><mark class="vm-mark"><strong>North</strong> bed and <button type="button" class="wl-ref">Plan</button></mark> next</p>');
    expect(html('==one== and ==a = b== #tag')).toMatch(/<mark class="vm-mark">one<\/mark> and <mark class="vm-mark">a = b<\/mark> <span class="vm-tag">#tag<\/span>/);
    for (const text of ['a == b and c == d', 'x ===y=== z', '==open', '== spaced ==', '====']) expect(html(text)).not.toContain('<mark');
    expect(html('==open and ==this==')).toContain('==open and <mark class="vm-mark">this</mark>');
  });

  it('shows a cited footnote, not an uncited one, and keeps its links in the page', () => {
    const out = html('Fact[^1].\n\n[^1]: Source.\n\n[^2]: Never cited.');
    expect(out).toContain('<a href="#user-content-fn-1">1</a>');
    expect(out).toContain('Source.');
    expect(out).not.toContain('Never cited');
    expect(out).not.toMatch(/href="#[^"]*" target=/);
    expect(out).toContain('<h2 class="sr-only" id="footnote-label">Footnotes</h2>');
  });

  it("lets a host draw each preview link its own way, given the note, the label and the plain link", () => {
    const seen: Array<Pick<VaultLink, 'title' | 'label'>> = [];
    const out = renderToStaticMarkup(createElement(VaultLinkProvider, {
      render: (link: VaultLink) => { seen.push({ title: link.title, label: link.label }); return createElement('mark', { 'data-note': link.title }, link.element); },
      children: createElement(VaultMarkdown, { text: 'See [[Plan|the plan]] and [https://example.com](https://example.com).', onOpenPreview: () => {} }),
    }));
    expect(seen).toEqual([{ title: 'Plan', label: 'the plan' }]);
    expect(out).toContain('<mark data-note="Plan"><button type="button" class="wl-ref">the plan</button></mark>');
    expect(out).toContain('<a href="https://example.com" target="_blank" rel="noreferrer">');
  });

  it('lets a host draw a block of code, and draws what it leaves as it is (#989)', () => {
    const seen: VaultCode[] = [];
    const out = renderToStaticMarkup(createElement(VaultCodeProvider, {
      render: (code: VaultCode) => { seen.push(code); return code.language === 'ts' ? createElement('figure', null, code.text) : null; },
      children: createElement(VaultMarkdown, { text: '```TS\na < b\n\nc\n```\n\n```\nplain\n```\n\n`inline`' }),
    }));
    expect(seen).toEqual([{ language: 'ts', text: 'a < b\n\nc' }, { language: '', text: 'plain' }]);
    expect(out).toContain('<figure>a &lt; b\n\nc</figure>');
    expect(out).toContain('<pre><code>plain\n</code></pre>');
    expect(html('```ts\nx\n```')).toBe('<pre><code class="language-ts">x\n</code></pre>');
  });

  it('lets a host show the nodes embedded on lines of their own, and leaves the others links (#989)', () => {
    const render = ({ title, part }: VaultEmbed) => createElement('section', null, `${title}|${part}`);
    const shown = (text: string): string => renderToStaticMarkup(createElement(VaultEmbedProvider, { embeds: { takes: (title: string) => !title.endsWith('.pdf'), render }, children: createElement(VaultMarkdown, { text }) }));
    expect(shown('above\n![[Plan#Part#Risks (old)|x]]\nbelow **it**')).toBe('<p>above\n</p>\n<section>Plan|Part#Risks (old)</section>\n<p>\nbelow <strong>it</strong></p>');
    expect(shown('![[A]]\n![[B#^id]]')).toBe('<section>A|</section>\n<section>B|^id</section>');
    expect(shown('- ![[A]]')).toContain('<section>A|</section>');
    expect(shown('> [!note]\n> ![[A]]')).toContain('<section>A|</section>');
    for (const text of ['see ![[A]] here', '![[a.pdf]]', '[[A]]', '`![[A]]`', '![[A]] ![[B]]']) expect(shown(text)).not.toContain('<section>');
    expect(shown('see ![[A]] here')).toContain('>A</a>');
    expect(html('![[Plan#Risks]]')).not.toContain('embed');
  });

  it('marks ==highlights== and #tags, but not in code or in a link', () => {
    const out = html('Quote ==highlighted== and ~~old~~, #tag-one and #2026/plan but not #123.');
    expect(out).toContain('<mark class="vm-mark">highlighted</mark>');
    expect(out).toContain('<del>old</del>');
    expect(out).toContain('<span class="vm-tag">#tag-one</span>');
    expect(out).toContain('<span class="vm-tag">#2026/plan</span>');
    expect(out).not.toContain('#123</span>');
    expect(html('`==code==` and `#notatag`')).not.toMatch(/<mark>|vm-tag/);
    expect(html('[site](https://example.com/page#section)')).not.toContain('vm-tag');
  });

  it('renders task lists with read-only boxes and wikilinks with their alias as preview buttons', () => {
    const out = html('- [ ] Call [[Acme Contact|the buyer]]\n- [x] Send the [deck](https://example.com/deck)');
    expect(out).toMatch(/<input[^>]*type="checkbox"[^>]*disabled=""/);
    expect(out).toMatch(/<input[^>]*checked=""[^>]*disabled=""|<input[^>]*disabled=""[^>]*checked=""/);
    expect(out).toContain('<button type="button" class="wl-ref">the buyer</button>');
    expect(out).toContain('<a href="https://example.com/deck" target="_blank" rel="noreferrer">deck</a>');
  });

  it('wraps itself for a host when asked, and renders no raw HTML', () => {
    expect(renderToStaticMarkup(createElement(VaultMarkdown, { text: 'x', className: 'vz-md' }))).toBe('<div class="vz-md"><p>x</p></div>');
    expect(html('<script>alert(1)</script> and <b>bold</b>')).not.toMatch(/<script>|<b>/);
  });

  it('hides comments as Obsidian does, and still shows other raw HTML as text (#818)', () => {
    const out = html([
      '<!-- ve:live:tasks -->',
      '- Ship it · noted 2026-03-04 <!-- memory:812 -->',
      '<!-- ve:live:end -->',
      '',
      'Before %%a private aside%% after.',
      '',
      '%%',
      'A whole block Obsidian hides.',
      '%%',
      '',
      'A <span>span</span> stays text.',
    ].join('\n'));
    expect(out).not.toContain('&lt;!--');
    expect(out).not.toContain('memory:812');
    expect(out).not.toContain('ve:live');
    expect(out).not.toContain('%%');
    expect(out).not.toContain('private aside');
    expect(out).not.toContain('Obsidian hides');
    expect(out).toContain('Ship it · noted 2026-03-04');
    expect(out).toContain('Before  after.');
    expect(out).toContain('A &lt;span&gt;span&lt;/span&gt; stays text.');
    expect(out).not.toContain('<span>span</span>');
  });

  it('leaves a comment in code as code (#818)', () => {
    const out = html('Use `<!-- here -->` and `%%this%%`.\n\n```html\n<!-- kept -->\n%% kept too %%\n```');
    expect(out).toContain('<code>&lt;!-- here --&gt;</code>');
    expect(out).toContain('<code>%%this%%</code>');
    expect(out).toContain('&lt;!-- kept --&gt;');
    expect(out).toContain('%% kept too %%');
  });
});

