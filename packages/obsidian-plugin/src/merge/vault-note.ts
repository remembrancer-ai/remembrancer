import type { MergeNote } from '@vault/client-core/merge';
import { engineNoteWriter } from '../chips/engine-write.js';
import { isTextOf } from '../engine/note-text.js';

/** A note of the vault for a merge: found by its path, and refused while Obsidian's text of it is
 *  not the text Engine holds, since the rest would be lost. */
export function vaultNote(note: { title: string; path: string; read(): Promise<string> }): MergeNote {
  return {
    title: note.title,
    async id(call) {
      const { id, contentHash } = await engineNoteWriter(call).read(note.path);
      if (contentHash !== null && !(await isTextOf(await note.read(), contentHash))) {
        throw new Error(`“${note.title}” has a change Engine has not read yet. Try again in a moment.`);
      }
      return id;
    },
  };
}
