import { useEffect, useState } from 'react';
import type { RenderVaultCode, VaultCode } from '@vault/chat-ui/markdown';
import { say, sayTrouble } from '../lib/toasts.js';
import { Icon } from '../ui/icon.js';
import type { Colored } from './coloring.js';
import { Diagram } from './diagram.js';
import { languageNamed } from './languages.js';

export const copyCode = (text: string): void => { void navigator.clipboard.writeText(text).then(() => say('Code copied.'), sayTrouble); };

/** Longer than this it stays in one color: nobody reads it for its colors, and it would hold up the page. */
const LONG = 50_000;

/** A block of code to read, in color when its language is known, with a button that copies it. */
function CodeBlock({ language, text }: VaultCode) {
  const [drawn, setDrawn] = useState<{ of: string; parts: Colored } | null>(null), of = `${language}\n${text}`;
  useEffect(() => {
    const known = text.length > LONG ? null : languageNamed(language);
    if (!known) return undefined;
    let here = true;
    // Without colors it can still be read, so a failure is no trouble to tell of.
    void import('./coloring.js').then(({ colored }) => colored(text, known)).then((parts) => { if (here) setDrawn({ of, parts }); }, () => {});
    return () => { here = false; };
  }, [language, text, of]);
  return (
    <div className="wa-code">
      <button type="button" className="wa-code-copy" aria-label="Copy the code" onClick={() => copyCode(text)}><span>{language}</span><Icon name="copy" size={13} /></button>
      <pre><code>{drawn?.of === of ? drawn.parts.map(({ text: part, look }, i) => (look ? <span key={i} className={look}>{part}</span> : part)) : text}</code></pre>
    </div>
  );
}

/** A `mermaid` block is a diagram, any other is code. */
export const renderCode: RenderVaultCode = (code) => (code.language === 'mermaid' && code.text.trim() !== '' ? <Diagram text={code.text}><CodeBlock {...code} /></Diagram> : <CodeBlock {...code} />);
