/** A reference to a node to preview: by id (viz rows) or by title (reference fields).
 *  `heading` is the one a link names in it (`[[Plan#Risks]]`), for a host that goes there. */
export type PreviewRef = { nodeId: string } | { title: string; heading?: string };
