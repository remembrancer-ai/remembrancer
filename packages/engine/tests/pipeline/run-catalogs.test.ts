import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type Database from 'better-sqlite3';
import { createTestDb } from '../helpers/db.js';
import { executeMutation } from '../../src/pipeline/execute.js';
import { RunCatalogs } from '../../src/pipeline/shared-catalogs.js';
import { LinkCanonicalizer, type LinkTargetNode } from '../../src/resolver/file-link.js';
import { resolveRelationship, type ReferenceCatalog } from '../../src/resolver/relationship-policy.js';
import type { ResolutionLookup } from '../../src/resolver/resolve.js';
import { WriteLockManager } from '../../src/sync/write-lock.js';

let db: Database.Database;
beforeEach(() => {
  db = createTestDb();
  node('garden', 'Notes/Garden.md', 'note');
  node('kitchen', 'Notes/Kitchen.md', 'note');
});
afterEach(() => { db.close(); });

function node(id: string, file_path: string, type: string) {
  db.prepare('INSERT INTO nodes (id, file_path, title, body) VALUES (?, ?, ?, ?)').run(id, file_path, file_path.split('/').at(-1)!.replace('.md', ''), '');
  db.prepare('INSERT INTO node_types (node_id, schema_type, sort_order) VALUES (?, ?, 0)').run(id, type);
}
const retype = (id: string, type: string) => db.prepare('UPDATE node_types SET schema_type = ? WHERE node_id = ?').run(type, id);
const rename = (id: string, title: string) => db.prepare('UPDATE nodes SET title = ?, file_path = ? WHERE id = ?').run(title, `Notes/${title}.md`, id);

/** Whether a link to `name` in a field for projects leads somewhere, as a write of `id` finds it. */
function found(catalogs: RunCatalogs, id: string, name: string, change: () => void = () => {}) {
  return catalogs.write(id, shared => {
    change();
    const { status } = resolveRelationship(shared.referenceCatalog(), { rawTarget: name, context: { origin: 'field', field: 'project', requiredType: 'project' } }, 2);
    return { status, named: shared.targetLookup().resolve(name)?.id ?? null };
  });
}

describe('the catalogs of a run of writes (#1062, #1065)', () => {
  it('hold the types each write gave its node, for that write and the ones after it', () => {
    const catalogs = new RunCatalogs(db);
    expect(found(catalogs, 'kitchen', 'Garden').status).toBe('unresolved');
    expect(found(catalogs, 'garden', 'Garden', () => retype('garden', 'project')).status).toBe('resolved');
    expect(found(catalogs, 'kitchen', 'Garden').status).toBe('resolved');
  });

  it('drop the types of a write that failed', () => {
    const catalogs = new RunCatalogs(db);
    expect(() => catalogs.write('garden', shared => db.transaction(() => {
      retype('garden', 'project');
      shared.referenceCatalog();
      throw new Error('refused');
    })())).toThrow('refused');
    expect(found(catalogs, 'kitchen', 'Garden').status).toBe('unresolved');
  });

  it('follow a new name, for that write and the ones after it', () => {
    const catalogs = new RunCatalogs(db);
    expect(found(catalogs, 'kitchen', 'Garden').named).toBe('garden');
    expect(found(catalogs, 'garden', 'Orchard', () => rename('garden', 'Orchard')).named).toBe('garden');
    expect(found(catalogs, 'kitchen', 'Orchard').named).toBe('garden');
    expect(found(catalogs, 'kitchen', 'Garden').named).toBeNull();
  });

  it('follow a new alias', () => {
    const catalogs = new RunCatalogs(db);
    const match = (name: string) => catalogs.write('kitchen', shared => shared.linkCanonicalizer.match(name)?.id ?? null);
    expect(match('The Plot')).toBeNull();
    catalogs.write('garden', () => db.prepare("INSERT INTO node_fields (node_id, field_name, value_json) VALUES ('garden', 'aliases', ?)").run('["The Plot"]'));
    expect(match('The Plot')).toBe('garden');
  });

  it('answer as ones built afresh would, after any run of moves and new types', () => {
    // Names two folders share, one in another case, and one with an accent in both spellings.
    const names = ['Garden', 'garden', 'Kitchen', 'Caf\u00e9', 'Cafe\u0301'];
    const folders = ['', 'Notes/', 'Trips/', 'Archive/Old/', 'Archive/New/'];
    db.exec('DELETE FROM nodes');
    const at = new Map<string, string>(names.flatMap((name, i) => [0, 1].map(n => [`${name}-${n}`, `${folders[(i + n) % folders.length]}${name}.md`] as const)));
    for (const [id, path] of at) node(id, path, 'note');
    const targets = [...names, 'KITCHEN', 'Garden#Beds', 'Nowhere', ...folders.flatMap(folder => names.flatMap(name => [`${folder}${name}`, `${folder}${name}.md`, `${folder}${name}#Beds`]))];
    const answers = (shared: { referenceCatalog: () => ReferenceCatalog; targetLookup: () => ResolutionLookup; linkCanonicalizer: LinkCanonicalizer }) => {
      const nodes = db.prepare('SELECT id, file_path, title FROM nodes ORDER BY id').all() as LinkTargetNode[];
      return {
        links: nodes.map(held => shared.linkCanonicalizer.linkTarget(held)),
        targets: targets.map(rawTarget => [rawTarget, shared.linkCanonicalizer.namesAnyNote(rawTarget), shared.linkCanonicalizer.match(rawTarget)?.id,
          shared.targetLookup().resolve(rawTarget), ...['project', null].map(requiredType =>
            resolveRelationship(shared.referenceCatalog(), { rawTarget, context: { origin: 'field', field: 'project', requiredType } as never }, 2))]),
      };
    };
    let seed = 1065;
    const pick = <T>(list: readonly T[]): T => list[(seed = (seed * 48271) % 2147483647) % list.length];
    const catalogs = new RunCatalogs(db);
    catalogs.write('Kitchen-0', answers);
    for (let step = 0; step < 150; step++) {
      const id = pick([...at.keys()]);
      catalogs.write(id, () => {
        const path = pick(folders) + at.get(id)!.split('/').at(-1);
        if (![...at.values()].includes(path)) { db.prepare('UPDATE nodes SET file_path = ? WHERE id = ?').run(path, id); at.set(id, path); }
        if (step % 3 === 0) retype(id, pick(['note', 'project']));
      });
      expect(catalogs.write('Kitchen-0', answers), `after step ${step}`).toEqual(new RunCatalogs(db).write('Kitchen-0', answers));
    }
  });

  it('read the vault once for a run of moves', () => {
    const catalogs = new RunCatalogs(db);
    catalogs.write('garden', () => {});
    const catalog = catalogs.referenceCatalog();
    catalogs.write('garden', () => db.prepare("UPDATE nodes SET file_path = 'Trips/Garden.md' WHERE id = 'garden'").run());
    expect(catalogs.referenceCatalog()).toBe(catalog);
    expect(found(catalogs, 'kitchen', 'Trips/Garden').named).toBe('garden');
    expect(found(catalogs, 'kitchen', 'Notes/Garden').named).toBeNull();
  });

  it('drop a move that was rolled back', () => {
    const catalogs = new RunCatalogs(db);
    catalogs.write('kitchen', shared => { shared.targetLookup().resolve('Garden'); });
    expect(() => db.transaction(() => {
      catalogs.write('garden', () => {
        db.prepare("UPDATE nodes SET file_path = 'Trips/Garden.md' WHERE id = 'garden'").run();
        catalogs.follow('garden');
        catalogs.write('kitchen', () => { throw new Error('refused'); });
      });
    })()).toThrow('refused');
    expect(found(catalogs, 'kitchen', 'Trips/Garden').named).toBeNull();
    expect(found(catalogs, 'kitchen', 'Notes/Garden').named).toBe('garden');
    // The same move made again is not taken for one already followed.
    catalogs.write('garden', () => db.prepare("UPDATE nodes SET file_path = 'Trips/Garden.md' WHERE id = 'garden'").run());
    expect(found(catalogs, 'kitchen', 'Trips/Garden').named).toBe('garden');
  });
});

describe("a write's undo step", () => {
  it('puts the file back, and keeps none of what the write read of the vault (#1062)', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const vaultPath = mkdtempSync(join(tmpdir(), 'vault-engine-undo-step-'));
    mkdirSync(join(vaultPath, '.obsidian')); // a wholly empty vault counts as away (vault-files.ts)
    try {
      const undos: Array<() => void> = [];
      const file = join(vaultPath, 'Seeds.md');
      const run = () => {
        const linkCanonicalizer = new LinkCanonicalizer(db);
        executeMutation(db, new WriteLockManager(), vaultPath, {
          source: 'tool', node_id: null, file_path: 'Seeds.md', title: 'Seeds', types: [], fields: {}, body: 'See [[Garden]].', linkCanonicalizer,
        }, undefined, undefined, { push: undo => undos.push(undo) });
        return new WeakRef(linkCanonicalizer);
      };
      const held = run();
      await new Promise(resolve => setTimeout(resolve, 0));
      gc();
      expect(undos).toHaveLength(1);
      expect(held.deref()).toBeUndefined();
      const written = readFileSync(file, 'utf8');
      writeFileSync(file, 'typed since');
      undos[0]();
      expect(readFileSync(file, 'utf8')).toBe('typed since');
      writeFileSync(file, written);
      undos[0]();
      expect(() => readFileSync(file)).toThrow('ENOENT');
    } finally {
      rmSync(vaultPath, { recursive: true, force: true });
    }
  });
});
