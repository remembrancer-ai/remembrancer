import { useMemo, useState } from 'react';
import { useRead } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import type { NodeRow } from '../lib/types.js';
import { useTypes } from '../note/types.js';
import { Button, Row, Shown } from '../ui/parts.js';
import { ChangeAll } from './bulk.js';

interface Elsewhere { type: string; folder: string; notes: number }

/** Notes that sit outside the folder their type is filed in. */
export function Filing() {
  const types = useTypes();
  const filed = useMemo(() => types.filter((row) => row.default_directory), [types]);
  const outside = ({ type, folder }: Pick<Elsewhere, 'type' | 'folder'>): object => ({ types: [type], without_path_prefix: `${folder}/` });
  const read = useRead<Elsewhere[]>(types.length === 0 ? null : `filing:${filed.map((row) => `${row.name}=${row.default_directory}`).join()}`, async () => ({
    data: (await Promise.all(filed.map(async (row) => {
      const place = { type: row.name, folder: row.default_directory!.replace(/\/+$/, '') };
      const { data } = await engine.run<{ nodes: NodeRow[]; total: number }>('query-nodes', { ...outside(place), limit: 1 });
      return { ...place, notes: data.total };
    }))).filter((row) => row.notes > 0), warnings: [],
  }));
  const [moving, setMoving] = useState<Elsewhere | null>(null);
  return (
    <>
      <section className="wa-card"><header className="wa-card-head"><h2>Filed somewhere else</h2></header>
        <Shown read={read} empty={(data) => data.length === 0 && (filed.length === 0 ? 'None of your types names a folder for its notes, so nothing can be out of place.' : 'Every note is in the folder its type is filed in.')}>{(data) => <>{data.map((row) => (
          <Row key={row.type} title={`${counted(row.notes, row.type)} outside ${row.folder}/`} note="Links keep working when a note moves."><Button look="outline" onClick={() => setMoving(row)}>Move {row.notes === 1 ? 'it' : `the ${count(row.notes)}`}…</Button></Row>
        ))}</>}</Shown></section>
      {moving && <ChangeAll title={`Move to ${moving.folder}/?`} action="Move them" which={{ query: outside(moving) }} change={{ set_directory: moving.folder }} said={(notes) => `${notes} moved to ${moving.folder}/.`} onClose={() => setMoving(null)} />}
    </>
  );
}
