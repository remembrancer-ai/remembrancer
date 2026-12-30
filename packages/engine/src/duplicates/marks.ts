import type Database from 'better-sqlite3';

/**
 * Notes the user said are not copies of each other (#940). Each mark is a set of notes, and it covers
 * every group whose notes are all in it: a group stays settled when one of its notes goes, and is
 * asked about again when another joins. Rows outlive their notes, so an undone deletion or merge
 * finds its group still settled.
 */
export class DuplicateMarks {
  private readonly marksOf: Database.Statement<[string], number>;

  constructor(private readonly db: Database.Database) {
    this.marksOf = db.prepare<[string], number>('SELECT mark FROM not_duplicates WHERE node_id = ?').pluck();
  }

  /** The marks that hold all of these notes. */
  private covering(nodeIds: readonly string[]): number[] {
    let marks: number[] | null = null;
    for (const id of nodeIds) {
      const held = new Set(this.marksOf.all(id));
      marks = marks === null ? [...held] : marks.filter(mark => held.has(mark));
      if (marks.length === 0) return [];
    }
    return marks ?? [];
  }

  covers(nodeIds: readonly string[]): boolean {
    return this.covering(nodeIds).length > 0;
  }

  /** False when they were marked already. */
  add(nodeIds: readonly string[]): boolean {
    return this.db.transaction(() => {
      if (this.covers(nodeIds)) return false;
      const mark = this.db.prepare('SELECT COALESCE(MAX(mark), 0) + 1 FROM not_duplicates').pluck().get() as number;
      const insert = this.db.prepare('INSERT INTO not_duplicates (mark, node_id, marked_at) VALUES (?, ?, ?)');
      const now = new Date().toISOString();
      for (const id of nodeIds) insert.run(mark, id, now);
      return true;
    })();
  }

  /** Takes back every mark that settles these notes. False when none did. */
  remove(nodeIds: readonly string[]): boolean {
    return this.db.transaction(() => {
      const marks = this.covering(nodeIds);
      for (const mark of marks) this.db.prepare('DELETE FROM not_duplicates WHERE mark = ?').run(mark);
      return marks.length > 0;
    })();
  }
}
