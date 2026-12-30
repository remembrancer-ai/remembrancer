import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { factDay } from '../src/lib/format.js';
import { curator, engine, ToolError } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import { MemoryDetails } from '../src/memory/details.js';
import { marks, reasonText, standing, subjectArgs } from '../src/memory/memory.js';
import { TidyUp } from '../src/memory/tidy-up.js';
import MemoryPage, { filtersOn, listArgs } from '../src/pages/memory.js';
import { chosenQuery } from '../src/runs/scope.js';
import { RunDialog } from '../src/runs/run-dialog.js';
import { choose } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

const base = { id: 1, source: 'chat', content: 'One', category: 'fact', metadata: null, created_at: '2026-12-01T10:00:00.000Z', updated_at: '', expired_at: null, valid_at: '2026-12-01T00:00:00.000Z', invalid_at: null, superseded_by: null, evidence_kind: 'conversation', evidence_node_id: null, evidence_ref: 'x', expire_reason: null, changed_by: null };

describe('a memory in words', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');

  it('stands as current, ending, ended, replaced or retired', () => {
    expect(standing(base, now).text).toBe('Current');
    expect(standing({ ...base, invalid_at: '2026-12-15T00:00:00.000Z' }, now).text).toBe('True until Dec 15');
    expect(standing({ ...base, invalid_at: '2026-12-05T00:00:00.000Z' }, now).text).toBe('Was true until Dec 5');
    expect(standing({ ...base, expired_at: 'x', superseded_by: 4 }, now).text).toBe('Replaced');
    expect(standing({ ...base, expired_at: 'x', expire_reason: 'deleted' }, now).text).toBe('Retired');
    expect(reasonText('duplicate-of:9')).toBe('it repeated another memory');
  });

  it('marks in a list only what sets a memory apart', () => {
    expect(marks(base, now)).toEqual([]);
    expect(marks({ ...base, always_show: true, open_question: { since: '', says: '' } }, now).map((mark) => mark.text)).toEqual(['Needs your answer', 'Always shown']);
    expect(marks({ ...base, invalid_at: '2026-12-05T00:00:00.000Z' }, now).map((mark) => mark.text)).toEqual(['Was true until Dec 5']);
  });

  it('keeps a day a day, whatever the time zone', () => {
    expect(factDay('2026-08-17T00:00:00.000Z', now)).toBe('Aug 17');
  });

  it('names its subjects by note where one is known', () => {
    expect(subjectArgs([{ name: 'Dana', node_id: 'n1', title: 'Dana Whitfield', status: 'linked', set_by: 'tool' }, { name: 'Elm team', node_id: null, title: null, status: 'unmatched', set_by: 'tool' }])).toEqual(['n1', 'Elm team']);
  });


  it('reads the list from the address', () => {
    expect(listArgs(new URLSearchParams('q=budget&about=n1&all=1'))).toEqual({ query: 'budget', search_mode: 'semantic', subject_of: 'n1', include_superseded: true });
    expect(listArgs(new URLSearchParams('q=budget&by=text&all=1&on=2026-09-01'))).toEqual({ query: 'budget', search_mode: 'fts', true_on: '2026-09-01', include_superseded: true });
    // A range is one entry in the address, open on either side.
    expect(listArgs(new URLSearchParams('became=2026-09-01..2026-09-30&recorded=2026-12-21..&ended=..2026-12-24&over=1&ask=1&on=2026-09-15'))).toEqual({
      owner_word: 'open', true_on: '2026-09-15', became_true_from: '2026-09-01', became_true_to: '2026-09-30', recorded_from: '2026-12-21', ended_to: '2026-12-24', ended: true,
    });
  });
});

describe('what the owner said', () => {
  const word = { at: '2026-12-10T09:00:00.000Z', act: 'corrected', via: 'web app', words: 'It is Lee' };
  const show = (over: object) => {
    const calls: Array<[string, unknown]> = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => { calls.push([name, args]); return { data: (name === 'query-nodes' ? { nodes: [] } : name === 'get-settings' ? {} : { ...base, lineage: [], history: [], owner_word: word, ...over }) as never, warnings: [] }; });
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={() => {}} /></VaultProvider>);
    return calls;
  };

  it('can be closed when it could not be read', async () => {
    vi.spyOn(engine, 'run').mockImplementation(async (name) => { if (name === 'get-memory') throw new ToolError('NOT_FOUND', 'No memory 1.'); return { data: {} as never, warnings: [] }; });
    const onClose = vi.fn();
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={onClose} /></VaultProvider>);
    await screen.findByText('No memory 1.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows it, and nothing to settle when no source disagrees', async () => {
    show({});
    expect(await screen.findByText(/You corrected it on .*“It is Lee”/)).toBeTruthy();
    expect(screen.queryByText('Still right')).toBeNull();
    expect(listArgs(new URLSearchParams('ask=1'))).toEqual({ owner_word: 'open' });
  });

  it('asks about a newer source that disagrees, and takes the answer', async () => {
    const calls = show({ open_question: { since: word.at, says: 'Dana runs it', memory_id: 2 } });
    expect(await screen.findByText(/Dana runs it/)).toBeTruthy();
    fireEvent.click(screen.getByText('Still right'));
    await waitFor(() => expect(calls.find(([name]) => name === 'update-memory')?.[1]).toEqual({ id: 1 }));
  });

  it('puts the question a check worded, and does not call a memory theirs that is not', async () => {
    const calls = show({ owner_word: undefined, open_question: { since: word.at, says: 'Lee has the pilot', ask: 'Who runs the pilot now?' } });
    expect(await screen.findByText('Who runs the pilot now? What was found: “Lee has the pilot”')).toBeTruthy();
    expect(screen.queryByText(/Something newer says otherwise/)).toBeNull();
    fireEvent.click(screen.getByText('Still right'));
    await waitFor(() => expect(calls.find(([name]) => name === 'update-memory')?.[1]).toEqual({ id: 1 }));
  });

  it('asks whether an ended one is over', async () => {
    const calls = show({ invalid_at: '2026-12-09T00:00:00.000Z', open_question: { since: word.at, says: 'It still runs' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Still true' }));
    await waitFor(() => expect(calls.find(([name]) => name === 'expire-memory')?.[1]).toEqual({ id: 1, reason: 'reactivated', reactivate: true }));
  });
});

describe('where it came from', () => {
  it('shows each source with its own words and who said them', async () => {
    const source = { kind: 'note', ref: null, quote: null, said_by: null };
    vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'query-nodes' ? { nodes: [] } : name === 'get-settings' ? {} : { ...base, lineage: [], history: [], sources: [
      { ...source, node_id: 'n1', title: 'Kickoff', quote: 'Dana runs the pilot', said_by: 'Lee Park' },
      { ...source, node_id: 'n2', title: 'Standup', quote: 'Dana has the pilot', said_by: 'the note' },
      { ...source, node_id: 'n3', title: null },
    ] }) as never, warnings: [] }));
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={() => {}} /></VaultProvider>);
    expect(await screen.findByText('“Dana runs the pilot” (Lee Park)')).toBeTruthy();
    expect(screen.getByText('Standup')).toBeTruthy();
    expect(screen.getByText('“Dana has the pilot”')).toBeTruthy();
    expect(screen.getByText('Deleted node')).toBeTruthy();
  });
});

describe('what changed', () => {
  it('names what tidying changed, not the time it keeps for an undo (#1021)', async () => {
    const was = '2026-12-01T00:00:00.000Z';
    const history = [
      { changed_at: '2026-12-02T00:00:00.000Z', change: 'edited', reason: 'tidied', previous: { was, valid_at: null, metadata: null, subjects: [] } },
      { changed_at: '2026-12-03T00:00:00.000Z', change: 'edited', reason: 'tidied-again', previous: { was } },
    ];
    vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'query-nodes' ? { nodes: [] } : name === 'get-settings' ? {} : { ...base, lineage: [], history }) as never, warnings: [] }));
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={() => {}} /></VaultProvider>);
    expect(await screen.findByText('Changed its date and who it is about')).toBeTruthy();
    expect(screen.getByText('Kept what Tidy up had changed')).toBeTruthy();
  });
});

describe('what every chat sees', () => {
  it('is turned on for one memory, and listed', async () => {
    const calls: Array<[string, unknown]> = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => { calls.push([name, args]); return { data: (name === 'query-nodes' ? { nodes: [] } : name === 'get-settings' ? {} : { ...base, lineage: [], history: [] }) as never, warnings: [] }; });
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={() => {}} /></VaultProvider>);
    fireEvent.click(await screen.findByLabelText('More'));
    fireEvent.click(await screen.findByText('Show it to every chat'));
    await waitFor(() => expect(calls.find(([name]) => name === 'update-memory')?.[1]).toEqual({ id: 1, always_show: true }));
    expect(listArgs(new URLSearchParams('always=1'))).toEqual({ always_show: true });
  });
});

describe('a paid run', () => {
  const answer = (sample: number) => ({ notes: 12, model: 'model-a', provider: null, sample: sample ? [{ id: 'n', title: 'Weekly sync', facts: [{ content: 'The pilot opens in May.' }] }] : [], sample_asked: sample, sample_cost_usd: null, estimated_cost_usd: 0.1, estimated_total_usd: 0.2, estimated_minutes: 2, ...(sample ? { next: { arguments: { limit_usd: 0.3 } } } : {}) });

  it('counts for free, shows a sample, and starts only with a limit', async () => {
    const calls: object[] = [];
    vi.spyOn(curator, 'run').mockImplementation(async (_, args) => { calls.push(args as object); const { sample, action } = args as { sample?: number; action?: string }; return { data: (action === 'start' ? { started: true } : answer(sample!)) as never, warnings: [] }; });
    const closed = vi.fn();
    render(<RunDialog job="extract-memories" args={chosenQuery({ kind: 'meeting', folder: '/Work/' })} onClose={closed} />);
    expect(await screen.findByText(/to read, with/)).toBeTruthy();
    expect(screen.queryByText(/Run it/)).toBeNull();
    fireEvent.click(screen.getByText('Try 5 first'));
    expect(await screen.findByText('The pilot opens in May.')).toBeTruthy();
    expect(screen.getByText('$0.20')).toBeTruthy();
    fireEvent.click(screen.getByText('Run it, up to $0.30'));
    await waitFor(() => expect(closed).toHaveBeenCalled());
    const query = { types: ['meeting'], path_prefix: 'Work/' };
    expect(calls).toEqual([{ query, sample: 0 }, { query, sample: 5 }, { action: 'start', query, limit_usd: 0.3 }]);
  });

  it('says so when another run is in the way', async () => {
    vi.spyOn(curator, 'run').mockImplementation(async (_, args) => ({ data: ((args as { action?: string }).action === 'start' ? { started: false } : answer((args as { sample: number }).sample)) as never, warnings: [] }));
    render(<RunDialog job="extract-memories" onClose={() => {}} />);
    await screen.findByText(/to read, with/);
    fireEvent.click(await screen.findByText('Try 5 first'));
    fireEvent.click(await screen.findByText(/Run it, up to/));
    expect(await screen.findByText(/Another run is still going/)).toBeTruthy();
  });

  it('shows why the count could not be made', async () => {
    vi.spyOn(curator, 'run').mockRejectedValue(new ToolError('INVALID_PARAMS', 'No such kind'));
    render(<RunDialog job="fill-fields" onClose={() => {}} />);
    expect(await screen.findByText('No such kind')).toBeTruthy();
  });
});

describe('the list’s filters', () => {
  it('names the ones that are on, as the list reads them', () => {
    const on = (query: string) => filtersOn(new URLSearchParams(query), 'Dana').map(({ text }) => text);
    expect(on('about=n1&kind=preference&from=owner&all=1')).toEqual(['About Dana', 'Preference', 'From you', 'With replaced and retired']);
    // Words are searched only where there are some.
    expect(on('on=2020-09-01&ask=1&always=1&all=1&by=text')).toEqual(['True on Sep 1, 2020', 'Needs your answer', 'Always shown', 'With replaced and retired']);
    expect(on('became=2020-09-01..2020-09-30&recorded=2020-12-21..&ended=..2020-12-24&over=1')).toEqual(['Became true Sep 1, 2020 to Sep 30, 2020', 'Recorded Dec 21, 2020 or later', 'Ended Dec 24, 2020 or earlier', 'Only ended facts']);
    expect(on('recorded=2020-12-21..2020-12-21')).toEqual(['Recorded on Dec 21, 2020']);
    expect(on('q=budget&by=text&ask=1')).toEqual(['Exact words', 'Needs your answer']);
  });

  it('are set behind one button, shown beside it, and taken off there', async () => {
    const asked: object[] = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
      if (name === 'list-memories') { asked.push(args as object); return { data: { memories: [base], total: 1 } as never, warnings: [] }; }
      return { data: { domains: {}, nodes: [] } as never, warnings: [] };
    });
    history.replaceState(null, '', '/app/memory');
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryPage /></VaultProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    choose(screen.getByLabelText('Source'), 'owner');
    fireEvent.click(screen.getByLabelText(/Always shown/));
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ source: 'owner', always_show: true }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove the filter From you' }));
    await waitFor(() => expect(asked.at(-1)).toEqual({ always_show: true, limit: 50 }));
    fireEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    const pick = (label: string, day: string): void => { fireEvent.change(screen.getByLabelText(label), { target: { value: day } }); fireEvent.blur(screen.getByLabelText(label)); };
    pick('Recorded from', '2026-12-01');
    pick('Recorded to', '2026-12-07');
    pick('True on', '2026-09-01');
    await waitFor(() => expect(asked.at(-1)).toEqual({ always_show: true, true_on: '2026-09-01', recorded_from: '2026-12-01', recorded_to: '2026-12-07', limit: 50 }));
    // A fact can be older than 2000; a year still being typed counts for nothing.
    pick('True on', '1999-09-01');
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ true_on: '1999-09-01' }));
    pick('True on', '0202-09-01');
    expect((screen.getByLabelText('True on') as HTMLInputElement).value).toBe('1999-09-01');
    pick('Recorded from', '');
    pick('True on', '');
    await waitFor(() => expect(asked.at(-1)).toEqual({ always_show: true, recorded_to: '2026-12-07', limit: 50 }));
  });
});

describe('tidying up', () => {
  const sample = { memory_id: 1, content: 'Dana likes tea' };
  const found = (over: object = {}) => ({ memories_read: 312, memories: 40, runs: [], groups: { subjects: { memories: 14, samples: [{ ...sample, subjects: ['Dana'] }] }, dates: { memories: 29, samples: [] }, ended: { memories: 0, samples: [] } }, ...over });
  const page = (answer: (args: { groups?: string[]; dry_run?: boolean; undo?: string }) => object) => {
    const calls: Array<Record<string, unknown>> = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
      if (name !== 'tidy-memories') return { data: { domains: {} } as never, warnings: [] };
      calls.push(args as Record<string, unknown>);
      return { data: answer(args as object) as never, warnings: [] };
    });
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><TidyUp /></VaultProvider>);
    return calls;
  };

  it('counts each memory once, whatever is chosen, and writes only the chosen groups', async () => {
    const calls = page(({ groups, dry_run: dry }) => (dry === false ? { memories: 29 } : groups ? found({ memories: 29, groups: { dates: { memories: 29, samples: [] } } }) : found()));
    // 14 and 29 are 43, but 3 memories are in both.
    expect(await screen.findByText('Checked all 312 memories. 40 can be improved, at no cost.')).toBeTruthy();
    expect(screen.queryByText('Bring back facts that used to be true')).toBeNull();
    fireEvent.click(screen.getByLabelText(/^Add who or what/));
    fireEvent.click(await screen.findByRole('button', { name: 'Update 29 memories' }));
    await waitFor(() => expect(calls).toContainEqual({ groups: ['dates'], samples: 0, dry_run: false }));
  });

  it('undoes one earlier run', async () => {
    const run = '2026-12-20T10:00:00.000Z';
    const calls = page(({ undo }) => (undo ? { restored: 11, changed_since: 1 } : { memories_read: 5, memories: 0, groups: {}, runs: [{ run, memories: 12, can_undo: 11, undone: 0 }, { run: '2026-12-01T10:00:00.000Z', memories: 2, can_undo: 0, undone: 2 }] }));
    expect(await screen.findByText('Checked all 5 memories. There is nothing to improve.')).toBeTruthy();
    expect(screen.getByText('Undone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContainEqual({ undo: run, dry_run: false }));
  });
});
