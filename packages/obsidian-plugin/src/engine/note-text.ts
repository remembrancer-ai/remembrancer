/** SHA-256 of a note's text, in hex: how Engine identifies the text of a file it has read. */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const BOM = '﻿';

/**
 * Whether `text`, as Obsidian read a file, is the text Engine holds under `hash`. Engine hashes a
 * file as it is on disk; Obsidian leaves out a leading byte-order mark when it reads one (seen in
 * Obsidian 1.15.1), so a file saved with a mark is the same text under either reading.
 */
export async function isTextOf(text: string, hash: string): Promise<boolean> {
  const bare = text.startsWith(BOM) ? text.slice(1) : text;
  return await sha256(bare) === hash || await sha256(BOM + bare) === hash;
}
