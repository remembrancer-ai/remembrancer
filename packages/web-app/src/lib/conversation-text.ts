import type { UIMessage } from 'ai';

/** A conversation as Markdown: what was asked and answered. Tool calls and thinking are left out. */
export function conversationText(messages: readonly UIMessage[]): string {
  return messages.flatMap((message) => {
    const said = message.parts.flatMap((part) => (part.type === 'text' ? [part.text.trim()] : [])).filter(Boolean).join('\n\n');
    if (said === '' || (message.role !== 'user' && message.role !== 'assistant')) return [];
    // A question is quoted, so headings in an answer stay the note's own.
    return [message.role === 'user' ? said.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n') : said];
  }).join('\n\n');
}
