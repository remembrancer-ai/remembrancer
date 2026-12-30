import { describe, expect, it } from 'vitest';
import { headingIn, wikilinkParts, wikilinksToMarkdownLinks, parseVaultHref } from '../src/index.js';

describe('wikilinksToMarkdownLinks', () => {
  it('converts a wikilink to a vault:// markdown link', () => {
    expect(wikilinksToMarkdownLinks('see [[Climate Plan]] today')).toBe('see [Climate Plan](vault://node/Climate%20Plan) today');
  });
  it('leaves text without wikilinks unchanged', () => {
    expect(wikilinksToMarkdownLinks('no links here')).toBe('no links here');
  });
  it('handles multiple wikilinks', () => {
    expect(wikilinksToMarkdownLinks('[[A]] and [[B]]')).toBe('[A](vault://node/A) and [B](vault://node/B)');
  });
  it('does not convert [[Foo]] inside an inline code span', () => {
    expect(wikilinksToMarkdownLinks('`[[Foo]]`')).toBe('`[[Foo]]`');
  });
  it('does not convert [[Bar]] inside a fenced code block', () => {
    const input = '```\nsome code [[Bar]] here\n```';
    expect(wikilinksToMarkdownLinks(input)).toBe(input);
  });
  it('converts wikilinks in plain text but not in adjacent code', () => {
    const input = 'see [[Baz]] and `[[Skip]]` and [[Also]]';
    expect(wikilinksToMarkdownLinks(input)).toBe(
      'see [Baz](vault://node/Baz) and `[[Skip]]` and [Also](vault://node/Also)'
    );
  });
  it('handles mixed fenced block + plain text with wikilinks', () => {
    const input = '[[Before]]\n```\n[[Inside]]\n```\n[[After]]';
    expect(wikilinksToMarkdownLinks(input)).toBe(
      '[Before](vault://node/Before)\n```\n[[Inside]]\n```\n[After](vault://node/After)'
    );
  });
});

describe('wikilinks as Obsidian reads them (#637)', () => {
  it('shows an alias, and opens the note it names', () => {
    expect(wikilinksToMarkdownLinks('Call [[Acme Contact|the buyer]]')).toBe('Call [the buyer](vault://node/Acme%20Contact)');
  });
  it('opens the note of a heading or block link, and shows the note without the heading', () => {
    expect(wikilinksToMarkdownLinks('see [[Other Note#Section]]')).toBe('see [Other Note](vault://node/Other%20Note#Section)');
    expect(wikilinksToMarkdownLinks('[[Other Note#^abc123]]')).toBe('[Other Note](vault://node/Other%20Note)');
    expect(wikilinksToMarkdownLinks('[[Other Note#Section|there]]')).toBe('[there](vault://node/Other%20Note#Section)');
    expect(parseVaultHref('vault://node/Other%20Note#Section')).toBe('Other Note');
  });
  it('names no note in a link to a heading of the same one', () => {
    expect(wikilinksToMarkdownLinks('see [[#Next (steps]]')).toBe('see [Next (steps](vault://node/#Next%20%28steps)');
    expect(parseVaultHref('vault://node/#Next')).toBe('');
    expect(wikilinksToMarkdownLinks('see [[#^abc123]]')).toBe('see abc123');
  });
  it('tells a heading from a note and from a block', () => {
    expect(['Plan', 'Plan#', 'Plan#^abc', 'Plan#Risks', '#Part#Risks '].map(headingIn)).toEqual([null, null, null, 'Risks', 'Part#Risks']);
  });
  it('makes an embed a link to its file, never an image', () => {
    expect(wikilinksToMarkdownLinks('![[Attachments/diagram.png]]')).toBe('[diagram.png](vault://node/Attachments%2Fdiagram.png)');
    // Its size goes along as the link's title.
    expect(wikilinksToMarkdownLinks('![[diagram.png|300]]')).toBe('[diagram.png](vault://node/diagram.png "300")');
    expect(wikilinksToMarkdownLinks('![[diagram.png|the plan|300x200]]')).toBe('[diagram.png](vault://node/diagram.png "300x200")');
    expect(wikilinksToMarkdownLinks('![[diagram.png|the plan]]')).toBe('[diagram.png](vault://node/diagram.png)');
  });
  it('escapes a bracket in the shown text so the link holds', () => {
    expect(wikilinksToMarkdownLinks('[[Plan|a [b c]]')).toBe('[a \\[b c](vault://node/Plan)');
  });
  it('leaves a code span over two lines alone, but not one that a blank line ends', () => {
    expect(wikilinksToMarkdownLinks('see `code\n[[Example Note]]` here')).toBe('see `code\n[[Example Note]]` here');
    // A blank line ends a paragraph, and so a code span: the backticks are literal and the links convert.
    expect(wikilinksToMarkdownLinks('a ` b\n\n[[Note]] `')).toBe('a ` b\n\n[Note](vault://node/Note) `');
  });

  it('leaves wikilinks in ~~~ fences alone too', () => {
    const input = '~~~\n[[Inside]]\n~~~';
    expect(wikilinksToMarkdownLinks(input)).toBe(input);
  });
});

describe('wikilinkParts', () => {
  it('splits target, heading and alias', () => {
    expect(wikilinkParts('Note')).toEqual({ target: 'Note', text: 'Note' });
    expect(wikilinkParts('Note|alias')).toEqual({ target: 'Note', text: 'alias' });
    // In a table, where a bar alone would end the cell.
    expect(wikilinkParts('Note\\|alias')).toEqual({ target: 'Note', text: 'alias' });
    expect(wikilinkParts(' Note#Head | shown ')).toEqual({ target: 'Note', text: 'shown' });
    expect(wikilinkParts('#Head')).toEqual({ target: '', text: 'Head' });
  });
});

describe('parseVaultHref', () => {
  it('decodes a vault node href to a title', () => {
    expect(parseVaultHref('vault://node/Climate%20Plan')).toBe('Climate Plan');
  });
  it('returns null for non-vault hrefs', () => {
    expect(parseVaultHref('https://example.com')).toBeNull();
    expect(parseVaultHref(undefined as unknown as string)).toBeNull();
  });
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Message } from '../src/index.js';

it('Message renders a chat wikilink as a clickable wl-ref button', () => {
  const msg = { id: 'm', role: 'assistant', parts: [{ type: 'text', text: 'see [[Climate Plan]]' }] } as never;
  const html = renderToStaticMarkup(createElement(Message, { message: msg, onOpenPreview: () => {} }));
  expect(html).toMatch(/<button[^>]*class="wl-ref"[^>]*>Climate Plan<\/button>/);
});
