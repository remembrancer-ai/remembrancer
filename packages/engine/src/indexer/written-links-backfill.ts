/**
 * #1085: a tool write or a save in an editor stored no written form for a link in a type's own
 * text field, so the database holds only the bare name of it while the file still shows the link.
 * The next write of such a node would take the link out of its file, whatever it changed.
 *
 * So, once, at the first start of an Engine that keeps those forms, each one is read from its
 * file and stored. Only from a file the database last read or wrote, and only where the text
 * reads as the stored value. No file is written, no value changes, and no version moves. While
 * a file is there but can't be read, the next start looks again.
 */
import { readFileSync } from 'node:fs';
import type Database from 'better-sqlite3';
import { getMeta, setMeta } from '../db/meta.js';
import { listGlobalFields } from '../global-fields/crud.js';
import { extractRawFieldTexts } from '../parser/raw-field-texts.js';
import { reconstructValue, type FieldColumns } from '../pipeline/classify-value.js';
import { safeVaultPath } from '../pipeline/safe-path.js';
import { isLinkField, rawTextInShape } from '../pipeline/written-texts.js';
import { refreshTypedReferences } from '../resolver/typed-refresh.js';
import { sha256 } from './hash.js';

export const WRITTEN_LINKS_META_KEY = 'written_links_backfill_v1';

/** Returns how many fields of how many nodes got their text back, or null when this ran before. */
export function backfillWrittenLinks(vaultPath: string, db: Database.Database): { fields: number; nodes: number } | null {
  if (getMeta(db, WRITTEN_LINKS_META_KEY) !== null) return null;
  const linkFields = new Set(listGlobalFields(db).filter(isLinkField).map(field => field.name));
  const fieldsOf = db.prepare('SELECT field_name, value_text, value_number, value_date, value_json, value_raw_text FROM node_fields WHERE node_id = ?');
  const setText = db.prepare('UPDATE node_fields SET value_raw_text = ? WHERE node_id = ? AND field_name = ?');
  const changed = new Set<string>();
  let fields = 0, nodes = 0, allRead = true;
  db.transaction(() => {
    for (const node of db.prepare('SELECT id, file_path, content_hash FROM nodes').all() as Array<{ id: string; file_path: string; content_hash: string | null }>) {
      let content: string;
      try {
        content = readFileSync(safeVaultPath(vaultPath, node.file_path), 'utf-8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') allRead = false;
        continue;
      }
      if (!content.includes('[[') || sha256(content) !== node.content_hash) continue;
      const texts = extractRawFieldTexts(content);
      const before = fields;
      for (const row of Object.keys(texts).length === 0 ? [] : fieldsOf.all(node.id) as Array<FieldColumns & { field_name: string; value_raw_text: string | null }>) {
        if (!Object.hasOwn(texts, row.field_name) || linkFields.has(row.field_name)) continue;
        const text = rawTextInShape(reconstructValue(row), texts[row.field_name]);
        if (text === null || text === row.value_raw_text) continue;
        setText.run(text, node.id, row.field_name);
        changed.add(row.field_name);
        fields++;
      }
      if (fields > before) nodes++;
    }
    // Under reference policy 2 a link in a text field is a link of the node; a tool write had dropped it.
    if (changed.size > 0) refreshTypedReferences(db, { kind: 'field', names: [...changed] });
    if (allRead) setMeta(db, WRITTEN_LINKS_META_KEY, new Date().toISOString());
  })();
  return { fields, nodes };
}
