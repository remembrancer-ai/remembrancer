import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { factDay } from '../src/lib/format.js';
import { curator, engine, ToolError } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import { MemoryDetails } from '../src/memory/details.js';
import { reasonText, standing, subjectArgs } from '../src/memory/memory.js';
import { listArgs } from '../src/pages/memory.js';
import { chosenQuery } from '../src/runs/scope.js';
import { RunDialog } from '../src/runs/run-dialog.js';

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

  it('keeps a day a day, whatever the time zone', () => {
    expect(factDay('2026-08-17T00:00:00.000Z', now)).toBe('Aug 17');
  });

  it('names its subjects by note where one is known', () => {
    expect(subjectArgs([{ name: 'Dana', node_id: 'n1', title: 'Dana Whitfield', status: 'linked', set_by: 'tool' }, { name: 'Elm team', node_id: null, title: null, status: 'unmatched', set_by: 'tool' }])).toEqual(['n1', 'Elm team']);
  });


  it('reads the list from the address', () => {
    expect(listArgs(new URLSearchParams('q=budget&about=n1&all=1'))).toEqual({ query: 'budget', search_mode: 'semantic', subject_of: 'n1', include_superseded: true });
    expect(listArgs(new URLSearchParams('q=budget&by=text&all=1&on=2026-09-01'))).toEqual({ query: 'budget', search_mode: 'fts', as_of: new Date('2026-09-01T23:59:59.999').toISOString() });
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
    fireEvent.click(await screen.findByText('It is still true'));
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
    expect(screen.getByText('A note that is gone')).toBeTruthy();
  });
});

describe('what every chat sees', () => {
  it('is turned on for one memory, and listed', async () => {
    const calls: Array<[string, unknown]> = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => { calls.push([name, args]); return { data: (name === 'query-nodes' ? { nodes: [] } : name === 'get-settings' ? {} : { ...base, lineage: [], history: [] }) as never, warnings: [] }; });
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><MemoryDetails id={1} onShow={() => {}} onClose={() => {}} /></VaultProvider>);
    fireEvent.click(await screen.findByLabelText('More'));
    fireEvent.click(await screen.findByText('Always show it to chats'));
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
    expect(await screen.findByText(/in scope/)).toBeTruthy();
    expect(screen.queryByText(/Run it/)).toBeNull();
    fireEvent.click(screen.getByText('Try it on 5 first'));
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
    await screen.findByText(/in scope/);
    fireEvent.click(await screen.findByText('Try it on 5 first'));
    fireEvent.click(await screen.findByText(/Run it, up to/));
    expect(await screen.findByText(/Another run is still going/)).toBeTruthy();
  });

  it('shows why the count could not be made', async () => {
    vi.spyOn(curator, 'run').mockRejectedValue(new ToolError('INVALID_PARAMS', 'No such kind'));
    render(<RunDialog job="fill-fields" onClose={() => {}} />);
    expect(await screen.findByText('No such kind')).toBeTruthy();
  });
});
