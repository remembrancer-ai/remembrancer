import { useState } from 'react';
import { useTool } from '../lib/data.js';
import { count, counted } from '../lib/format.js';
import { engine } from '../lib/server.js';
import { sayTrouble, wrote } from '../lib/toasts.js';
import { noteHref } from '../lib/vault.js';
import { useTypes } from '../note/types.js';
import { schemaTrouble } from '../schema/schema.js';
import { TypeForm } from '../schema/type-dialogs.js';
import { Link } from '../ui/link.js';
import { Button, Dialog, Pager, Quiet, Row, Shown } from '../ui/parts.js';
import { changeAll, failedWords } from './bulk.js';

interface NoteRef { id: string; title: string; path: string }
interface Shares { folders: Share[]; title_patterns: Share[]; label_lines: Share[]; headings: Share[]; fields: Share[] }
interface Share { name: string; share: number }
interface Group { group: number; notes: number; cohesion: number; samples: NoteRef[]; shared: Shares }
interface Survey { survey_id: string; scope: { notes: number; surveyed: number; not_indexed: number; truncated: boolean }; groups: Group[]; ungrouped: { notes: number; samples: NoteRef[] } }

/** What a group's notes have in common, in a line. */
export function sharedWords(shared: Shares): string {
  const most = (shares: Share[]): string => shares.filter(({ share }) => share >= 0.3).slice(0, 3).map(({ name }) => (name === '/' ? 'the top folder' : name)).join(', ');
  const parts = [['in', most(shared.folders)], ['named', most(shared.title_patterns)], ['with lines for', most(shared.label_lines)], ['with headings', most(shared.headings)], ['with', most(shared.fields)]] as const;
  return parts.filter(([, names]) => names !== '').map(([word, names]) => `${word} ${names}`).join(', ');
}

async function members(survey: string, group: number): Promise<string[]> {
  const ids: string[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data } = await engine.run<{ total: number; members: NoteRef[] }>('survey-nodes', { members_of: { survey_id: survey, group }, limit: 500, offset });
    ids.push(...data.members.map((note) => note.id));
    if (data.members.length < 500 || ids.length >= data.total) return ids;
  }
}

/** A look at one group's notes before it is given a type. */
function GroupNotes({ survey, group, onClose }: { survey: string; group: Group; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const read = useTool<{ total: number; members: NoteRef[] }>(engine, 'survey-nodes', { members_of: { survey_id: survey, group: group.group }, limit: 100, offset });
  return <Dialog title={`${count(group.notes)} alike`} onClose={onClose}><div className="wa-form"><Shown read={read}>{(data) => <div className="wa-card wa-choices">{data.members.map((note) => <Row key={note.id} title={<Link className="wa-link" to={noteHref({ nodeId: note.id })}>{note.title}</Link>} note={note.path} />)}<Pager offset={offset} page={100} total={data.total} onChange={setOffset} /></div>}</Shown></div></Dialog>;
}

const NEW = '\u0000new';

/** Untyped notes gathered by likeness, each group ready to be given a type. */
export function SurveyUntyped() {
  const read = useTool<Survey>(engine, 'survey-nodes', {}, { quiet: true });
  const types = useTypes().filter((row) => row.has_schema);
  const [given, setGiven] = useState<Record<number, string>>({});
  const [making, setMaking] = useState<number | null>(null);
  const [shown, setShown] = useState<Group | null>(null);
  const [busy, setBusy] = useState(false);
  const again = (): void => { setGiven({}); read.reload(); };
  const apply = async (survey: Survey): Promise<void> => {
    setBusy(true);
    const operations: string[] = [];
    const failed: Array<{ file_path: string; error: string }> = [];
    let updated = 0;
    try {
      for (const group of survey.groups) {
        const type = given[group.group];
        if (!type) continue;
        const done = await changeAll({ ids: await members(survey.survey_id, group.group) }, { add_types: [type] });
        updated += done.updated;
        operations.push(...done.operations);
        failed.push(...done.failed);
        if (done.stopped) throw done.stopped;
      }
    } catch (error) { sayTrouble(schemaTrouble(error)); } finally { setBusy(false); }
    // A note whose text doesn't fit the type's fields is refused by itself; the others go through.
    if (failed.length > 0) sayTrouble(failedWords(failed));
    if (updated > 0) { wrote(`${count(updated)} ${updated === 1 ? 'node has' : 'nodes have'} a type now.`, operations); again(); }
  };
  return (
    <Shown read={read} empty={(data) => data.scope.notes === 0 && 'Every node has a type.'}>{(survey) => {
      const chosen = survey.groups.filter((group) => given[group.group]);
      return (
        <section className="wa-card">
          <header className="wa-card-head"><h2>{counted(survey.scope.notes, 'node')} without a type</h2><Button icon="refresh" disabled={read.busy || busy} onClick={again}>{read.busy ? 'Checking…' : 'Check again'}</Button>
            <Button look="primary" disabled={busy || chosen.length === 0} onClick={() => void apply(survey)}>{busy ? 'Working…' : chosen.length === 0 ? 'Give them types' : `Give ${count(chosen.reduce((sum, group) => sum + group.notes, 0))} a type`}</Button></header>
          <div className="wa-scroll-x"><table className="wa-table"><thead><tr><th>Examples</th><th>In common</th><th className="is-num">Nodes</th><th>Type</th></tr></thead><tbody>
            {survey.groups.map((group) => (
              <tr key={group.group}>
                <td><button type="button" className="wa-link" onClick={() => setShown(group)}>{group.samples.slice(0, 3).map((note) => note.title).join(', ')}{group.notes > 3 && '…'}</button></td>
                <td className="wa-dim">{sharedWords(group.shared) || '—'}</td><td className="is-num">{count(group.notes)}</td>
                <td><select className="wa-select" aria-label={`Type for ${group.samples[0]?.title ?? 'this group'}`} value={given[group.group] ?? ''} onChange={(event) => { if (event.target.value === NEW) setMaking(group.group); else setGiven({ ...given, [group.group]: event.target.value }); }}><option value="">No change</option>{types.map((row) => <option key={row.name}>{row.name}</option>)}<option value={NEW}>A new type…</option></select></td>
              </tr>
            ))}
          </tbody></table></div>
          {survey.ungrouped.notes > 0 && <Quiet>{count(survey.ungrouped.notes)} more don’t fit a group.</Quiet>}
          {survey.scope.not_indexed > 0 && <Quiet>{count(survey.scope.not_indexed)} aren’t indexed yet, so they are left out.</Quiet>}
          {making !== null && <TypeForm onClose={() => setMaking(null)} onSaved={(name) => setGiven((now) => ({ ...now, [making]: name }))} />}
          {shown && <GroupNotes survey={survey.survey_id} group={shown} onClose={() => setShown(null)} />}
        </section>
      );
    }}</Shown>
  );
}
