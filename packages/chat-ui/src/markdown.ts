/** The vault Markdown renderer on its own (`@vault/chat-ui/markdown`), for other hosts' views (the
 *  board's One note view in `@vault/viz-ui`, #637) without the rest of chat. */
export { VaultMarkdown } from './vault-markdown.js';
export { VaultLinkProvider, useRenderVaultLink, type RenderVaultLink, type VaultLink } from './vault-links.js';
export { VaultCodeProvider, type RenderVaultCode, type VaultCode } from './vault-code.js';
export { VaultEmbedProvider, type VaultEmbed, type VaultEmbeds } from './vault-embeds.js';
export { markdownBlocks, type MarkdownBlock } from './markdown-blocks.js';
export { commentsIn, withoutComments } from './obsidian-comments.js';
export { headingIn, splitAlias, wikilinkParts, wikilinksToMarkdownLinks, parseVaultHref, withoutLinkBrackets } from './chat-wikilinks.js';
export { noteLinks, touches, type NoteLink } from './note-links.js';
export type { PreviewRef } from './preview-ref.js';
