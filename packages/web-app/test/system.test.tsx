import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { descriptorsFor, type FeatureRow, type SettingDescriptor } from '@vault/settings-registry';
import { keptFor } from '../src/activity/changes.js';
import { editWords, Files } from '../src/activity/files.js';
import { Health } from '../src/activity/health.js';
import { forgetAnswers } from '../src/lib/data.js';
import { changeText, isJournal, whoMade } from '../src/lib/changes.js';
import type { UndoOperation } from '../src/lib/types.js';
import { curator, engine, type ToolReply } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import { Connection } from '../src/settings/connection.js';
import { Feature } from '../src/settings/features.js';
import { whyText } from '../src/settings/models.js';
import { Setting } from '../src/settings/setting.js';
import { fromText, keyLabel, movedWords, plain, save, toText } from '../src/settings/settings.js';
import UsagePage, { resetsAt } from '../src/pages/usage.js';
import { barsOf, certainty, csv, groupName, rangeOf, report, reportArgs, topOf, type UsageGroup } from '../src/usage/report.js';
import { choose, optionsOf } from '../../chat-ui/test/choose.js';

afterEach(() => { cleanup(); forgetAnswers(); vi.restoreAllMocks(); });

const setting = (domain: 'curator' | 'engine' | 'vault' | 'chat', key: string): SettingDescriptor => descriptorsFor(domain).find((descriptor) => descriptor.key === key)!;

describe('changes', () => {
  const said = (source_tool: string, description: string, on?: string) => changeText({ source_tool, description }, on);

  it.each([
    ['create-node', "create-node: 'Weekly sync'", 'Created Weekly sync'],
    ['delete-node', "delete-node: 'It's over'", "Deleted It's over"],
    ['update-node', "update-node: 1 field on 'Bean stew'", 'Changed a field of Bean stew'],
    ['update-node', "update-node: 3 fields on 'Bean stew'", 'Changed 3 fields of Bean stew'],
    ['update-node', "update-node: append_body on 'Bean stew'", 'Added text to Bean stew'],
    ['update-node', "update-node: title on 'Bean stew'", 'Renamed Bean stew'],
    ['update-node', "update-node: directory on 'Bean stew'", 'Moved Bean stew'],
    ['update-node', "update-node: add_types, remove_types on 'Bean stew'", 'Changed the type of Bean stew'],
    ['update-node', "update-node: 2 fields, body on 'Notes on 'on' and off'", "Edited Notes on 'on' and off"],
    ['update-node', 'edit session: Bean stew', 'Edited Bean stew'],
    ['update-node', 'update-node query: updating 4 node(s)', 'Edited 4 nodes'],
    ['update-node', 'reference_edit: add project', 'Added a link in the field project'],
    ['batch-mutate', 'batch-mutate: 3 ops (1 create, 2 update)', 'Created 1 node, edited 2 nodes'],
    ['merge-nodes', "merge-nodes: 2 notes into 'Bean stew'", 'Merged 2 nodes into Bean stew'],
    ['wiki-write', 'wiki-write: Atlas Wiki', 'Wrote the wiki page Atlas Wiki'],
    ['wiki-reconcile', 'wiki-reconcile: Atlas (0 page operations)', 'Updated the wiki about Atlas'],
    ['create-schema', 'create-schema: recipe', 'Added the type recipe'],
    ['update-schema', 'update-schema: recipe (+1/-0/~0 claims)', 'Changed the type recipe'],
    ['rename-global-field', 'rename-global-field: due -> due date', 'Renamed the field due to due date'],
    ['rename-global-field', 'rename-global-field: attendees merged into people involved', 'Merged the field attendees into people involved'],
    ['recover-dates', 'recover-dates: up to 12 notes (date)', 'Filled in missing dates'],
    ['archive-source', 'archive-source: Recordings/2026-12-01 call.md', 'Archived the recording 2026-12-01 call'],
    ['archive-source', 'archive-source: Recordings/2026-12-01 call.md (purge)', 'Deleted the recording 2026-12-01 call'],
    ['archive-source', 'archive-source sweep (limit 20)', 'Archived old recordings'],
    ['refresh-model-pricing', 'refresh-model-pricing: 1 model note', 'Updated the prices of 1 model'],
    ['some-tool', 'something else', 'something else'],
  ])('says in words what %s did: %s', (tool, description, words) => expect(said(tool, description)).toBe(words));

  it('leaves out a node\'s name on its own page', () => {
    expect([said('update-node', "update-node: 2 fields on 'Bean stew'", 'Bean stew'), said('merge-nodes', "merge-nodes: 1 note into 'Bean stew'", 'Soup')]).toEqual(['Changed 2 fields', 'Merged 1 node into Bean stew']);
  });

  it.each([
    ['web app', 'You'], ['web app chat', 'Chat'], ['Obsidian', 'You, in Obsidian'], ['Obsidian chat', 'Chat in Obsidian'], ['Curator', 'Curator'],
    ['client 1a2b3c4d "Claude"', 'Claude'], ['client 1a2b3c4d', 'Client 1a2b3c4d'], ['a local client', 'A local client'], [null, null], [undefined, null],
  ])('says who made it: %s', (made_by, words) => expect(whoMade({ made_by })).toBe(words));

  it('knows the Curator\'s journal from a node about it', () => {
    const at = (description: string) => isJournal({ source_tool: 'update-node', description } as UndoOperation);
    expect([at("update-node: append_body on 'Curator Journal — 2026-12'"), at("update-node: append_body on 'Reading the Curator Journal'")]).toEqual([true, false]);
  });

  it('says how long an undo is still there', () => {
    const at = '2026-12-11T10:00:00Z';
    expect([keptFor(at, 24, Date.parse(at)), keptFor(at, 24, Date.parse(at) + 23.5 * 3_600_000), keptFor(at, 168, Date.parse(at)), keptFor(at, 1, Date.parse(at) + 3_700_000)]).toEqual(['24 h', '30 min', '7 days', 'about to expire']);
  });

  it('says what became of a value', () => {
    expect(editWords({ event_type: 'value-rejected', details: { field: 'due', rejected_value: 'soon', retained_value: null } })).toBe('due: soon doesn’t fit the field, so it stays nothing');
    expect(editWords({ event_type: 'fields-orphaned', details: { orphaned_fields: ['course', 'serves'] } })).toBe('No longer part of its type: course, serves');
    expect(editWords({ event_type: 'something-new', details: {} })).toBe('Something new');
  });
});

describe('usage', () => {
  const group = (over: Partial<UsageGroup>): UsageGroup => ({ events: 2, input_tokens: 10, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, audio_seconds: 0, cost_usd: 0.5, provider_reported_usd: 0, estimated_usd: 0, unpriced_events: 0, incomplete_usage_events: 0, ...over });

  it('never calls an unknown cost free', () => {
    expect(certainty(group({ cost_usd: 0, unpriced_events: 2 }))).toBe('No price set');
    expect(certainty(group({ estimated_usd: 0.5, unpriced_events: 1 }))).toBe('Estimated from prices, 1 without a price');
    expect(certainty(group({ provider_reported_usd: 0.3, estimated_usd: 0.2 }))).toBe('Part billed, part estimated');
    expect(certainty(group({ cost_usd: 0 }))).toBe('Free');
  });

  it('draws every day, also those without a call, and thicker bars for a long range', () => {
    const days = [group({ day: '2026-12-02', cost_usd: 0.5 }), group({ day: '2026-12-09', cost_usd: 0.25, events: 1 })];
    const short = barsOf({ from: '2026-12-01', to: '2026-12-09' }, days);
    expect([short.every, short.bars.length, short.bars[0]!.cost, short.bars[1]]).toEqual(['day', 9, 0, { from: '2026-12-02', to: '2026-12-02', cost: 0.5, calls: 2 }]);
    const weeks = barsOf({ from: '2026-10-01', to: '2026-12-09' }, days);
    expect([weeks.every, weeks.bars.length]).toEqual(['week', 10]);
    expect(weeks.bars.at(-1)).toEqual({ from: '2026-12-03', to: '2026-12-09', cost: 0.25, calls: 1 });
    expect(barsOf({ from: '2025-01-15', to: '2026-12-09' }, days).bars.at(-1)).toEqual({ from: '2026-12-01', to: '2026-12-09', cost: 0.75, calls: 3 });
    expect(barsOf({ from: '2000-01-01', to: '2026-12-09' }, days).every).toBe('year');
  });

  it('says whose midnight ends the day of the limit', () => {
    expect([resetsAt('Europe/Paris', 'Europe/Paris'), resetsAt('America/New_York', 'Europe/Paris'), resetsAt('', 'Europe/Paris')]).toEqual(['Resets at midnight', 'Resets at midnight in New York', 'Resets at midnight where the Curator runs']);
  });

  it('tops the scale at a round amount', () => {
    expect([0.71, 0.8, 0.81, 1.2, 0.03, 37, 0.0021, 0].map(topOf)).toEqual([0.8, 0.8, 1, 2, 0.04, 40, 0.004, 0.001]);
  });

  it('has one date picker and one total, and says what the total leaves out', async () => {
    const asked: Array<Record<string, unknown>> = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args = {}) => {
      if (name !== 'usage-report') return { data: { domains: {} } as never, warnings: [] };
      asked.push(args as Record<string, unknown>);
      const by = (args as { group_by?: string[] }).group_by;
      const totals = group({ events: 12, cost_usd: 4.2, provider_reported_usd: 4, estimated_usd: 0.2, unpriced_events: 3 });
      const groups = by?.[0] === 'day' ? [group({ day: '2026-12-02', cost_usd: 4.2 })] : by ? [group({ service: 'curator', purpose: 'memory-check', cost_usd: 4.2 }), group({ service: 'chat-web', purpose: 'chat', cost_usd: 0, unpriced_events: 2 })] : [];
      return { data: { groups, group_count: groups.length, totals, reconciliation: { intervals: 5, provider_usd: 4.4, ledger_usd: 4, gap_usd: 0.4 } } as never, warnings: [] };
    });
    history.replaceState(null, '', '/app/usage?from=2026-12-01&to=2026-12-05');
    render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><UsagePage /></VaultProvider>);
    expect((await screen.findByRole('img')).getAttribute('aria-label')).toBe('Spend per day. The highest is $4.20, Dec 2.');
    expect(screen.getByText('12 calls, Dec 1 to Dec 5')).toBeTruthy();
    expect(screen.getByText('3 calls without a price')).toBeTruthy();
    expect(await screen.findByText('No price set')).toBeTruthy();
    expect(screen.getByText(/OpenRouter reports \$4\.40 for 5 days of these/)).toBeTruthy();
    expect(screen.queryByLabelText('From')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dec 1 to Dec 5' }));
    expect(screen.getByLabelText('From')).toBeTruthy();
    // The Day split is the answer the chart has: nothing more is read.
    const before = asked.length;
    fireEvent.click(screen.getByRole('tab', { name: 'Day' }));
    expect(await screen.findByRole('cell', { name: 'Dec 2' })).toBeTruthy();
    expect(asked).toHaveLength(before);
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }));
    await waitFor(() => expect(location.search).toBe('?by=day'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // A day typed just before a click outside counts, though nothing waited for it.
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }));
    screen.getByLabelText('From').focus();
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-05' } });
    fireEvent.pointerDown(document.body);
    expect(new URLSearchParams(location.search).get('from')).toBe('2026-01-05');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('writes names a spreadsheet reads as text, never as a formula', () => {
    const text = csv([group({ provider: 'x', model: 'a "b", c' }), group({ provider: 'x', model: '=1+1' }), group({ provider: 'x', model: '=SUM(1,2)' })], 'model').split('\r\n');
    expect(text[0]).toMatch(/^provider,model,events,/);
    expect(text[1]).toMatch(/^x,"a ""b"", c",2,/);
    expect(text[2]).toMatch(/^x,'=1\+1,2,/);
    expect(text[3]).toMatch(/^x,"'=SUM\(1,2\)",2,/);
    expect(groupName(group({ service: 'chat-web', purpose: 'title-generation' }), 'purpose')).toBe('Chat titles in the browser');
    expect(groupName(group({ service: 'curator', purpose: 'memory-sweep' }), 'purpose')).toBe('Collecting memories');
    // One the app has no name for, from a newer Engine.
    expect(groupName(group({ service: 'curator', purpose: 'new-kind-of-run' }), 'purpose')).toBe('New kind of run');
  });

  it('reads every line for a download, past what one answer holds', async () => {
    const lines = Array.from({ length: 2300 }, (_, i) => group({ conversation: `c${i}` }));
    const run = vi.spyOn(engine, 'run').mockImplementation(async (_name: string, args: object = {}) => {
      const { offset = 0, limit } = args as { offset?: number; limit: number };
      return { data: { groups: lines.slice(offset, offset + limit), group_count: lines.length, totals: group({}) } as never, warnings: [] };
    });
    const range = { from: '2026-12-01', to: '2026-12-05' };
    expect((await report(range, 'conversation')).groups).toHaveLength(2300);
    expect(run).toHaveBeenCalledTimes(3);
    expect((await report(range, 'conversation', 50)).groups).toHaveLength(50);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('counts a day the clocks change on whole, under its own date', async () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      const asked: Array<Record<string, unknown>> = [];
      vi.spyOn(engine, 'run').mockImplementation(async (_name: string, args: object = {}) => {
        const { group_by, since, utc_offset_minutes } = args as { group_by?: string[]; since: string; utc_offset_minutes: number };
        asked.push(args as Record<string, unknown>);
        // Midnight where the reader is, by the offset asked for: the first day of each run.
        const day = new Date(Date.parse(since) + utc_offset_minutes * 60_000).toISOString().slice(0, 10);
        return { data: { groups: group_by ? [group({ day })] : [], group_count: group_by ? 1 : 0, totals: group({ events: 5 }) } as never, warnings: [] };
      });
      const { groups } = await report({ from: '2026-10-30', to: '2026-11-03' }, 'day');
      expect(groups.map((line) => [line.day, line.events])).toEqual([['2026-11-02', 2], ['2026-11-01', 5], ['2026-10-30', 2]]);
      expect(asked.filter((args) => args['group_by']).map((args) => [args['since'], args['until'], args['utc_offset_minutes']])).toEqual([
        ['2026-10-30T04:00:00.000Z', '2026-11-01T03:59:59.999Z', -240], ['2026-11-02T05:00:00.000Z', '2026-11-04T04:59:59.999Z', -300]]);
      expect(asked).toContainEqual({ since: '2026-11-01T04:00:00.000Z', until: '2026-11-02T04:59:59.999Z', utc_offset_minutes: -240, limit: 1 });
    } finally { if (zone === undefined) delete process.env['TZ']; else process.env['TZ'] = zone; }
  });

  it('reads a range from the address, in order, and as whole local days', () => {
    const now = new Date(2026, 11, 11, 15);
    expect(rangeOf(null, null, now)).toEqual({ from: '2026-11-12', to: '2026-12-11' });
    expect(rangeOf('2026-12-05', '2026-12-01', now)).toEqual({ from: '2026-12-01', to: '2026-12-05' });
    expect(rangeOf('0002-12-01', '2026-12-11', now).from).toBe('2026-11-12');
    expect(rangeOf('nonsense', '2026-12-11', now).from).toBe('2026-11-12');
    const { since, until } = reportArgs({ from: '2026-12-01', to: '2026-12-05' });
    expect([since, until]).toEqual([new Date(2026, 11, 1).toISOString(), new Date(2026, 11, 5, 23, 59, 59, 999).toISOString()]);
  });
});

describe('a setting', () => {
  it('shows and reads a sum kept in cents as dollars', () => {
    const budget = setting('curator', 'dailyBudgetCents');
    expect([keyLabel(budget.key), toText(budget, 150)]).toEqual(['Daily limit', '1.50']);
    expect(fromText(budget, '2.35')).toEqual({ value: 235 });
    expect(fromText(budget, 'lots')).toHaveProperty('problem');
  });

  it('reads lists by line, and calls settings by the names on the page', () => {
    expect(fromText(setting('engine', 'excludeDirs'), 'Archive\n\n Old ')).toEqual({ value: ['Archive', 'Old'] });
    expect(plain('`topicEarlyRefreshEnabled` is off (#429), see getSettings')).toBe('“Refresh topic wikis early” is off, see getSettings');
  });

  it('throws what the Engine only warned about', async () => {
    vi.spyOn(engine, 'run').mockResolvedValue({ data: { applied: [] } as never, warnings: [{ code: 'SETTINGS_INVALID_VALUE', message: 'dailyBudgetCents must be >= 1' }] });
    await expect(save('curator', { dailyBudgetCents: 0 })).rejects.toThrow('must be >= 1');
  });

  it('says what a change moved', () => {
    expect(movedWords({ model_jobs_moved: [{ job: 'a', label: 'Wiki planning', from: 'A', to: 'B' }, { job: 'b', label: 'Wiki pages', from: 'A', to: 'B' }] })).toBe('2 jobs run on B now.');
    expect(movedWords({ features_moved: [{ feature: 'f', label: 'F', summary: '', notices: ['memorySweepTypes is empty'] }] })).toBe('“Types to read” is empty');
    expect(whyText({ source: 'inherited', inherited_from: 'model' } as never)).toBe('Uses the main model, as none is set for this job');
  });
});

describe('the settings page', () => {
  const open = (effective: Record<string, unknown>, domain: string) => {
    const patches: object[] = [];
    vi.spyOn(engine, 'run').mockImplementation(async (name, args): Promise<ToolReply<never>> => {
      if (name === 'update-settings') { patches.push(args as object); return { data: { applied: [] } as never, warnings: [] }; }
      if (name === 'get-settings') return { data: { settingsDir: 'Settings', domains: { [domain]: { effective, stored: {}, version: 1, issues: [] }, models: { catalog: [{ title: 'Model A', enabled: true }, { title: 'Model B', enabled: true }] } } } as never, warnings: [] };
      return { data: (name === 'list-schemas' ? [{ name: 'meeting', has_schema: true, node_count: 3 }, { name: 'call', has_schema: true, node_count: 1 }] : []) as never, warnings: [] };
    });
    return patches;
  };
  const within = (node: React.ReactNode) => render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}>{node}</VaultProvider>);

  it('saves a chosen model as a link, and none as the model it falls back on', async () => {
    const patches = open({ journalModel: '[[Model A]]' }, 'curator');
    within(<Setting descriptor={setting('curator', 'journalModel')} />);
    const select = await screen.findByLabelText('Model') as HTMLButtonElement;
    await waitFor(() => expect(select.value).toBe('Model A'));
    choose(select, 'Model B');
    await waitFor(() => expect(patches).toEqual([{ domain: 'curator', patch: { journalModel: '[[Model B]]' } }]));
    expect(optionsOf(select)[0]!.text).toBe('Same as the main model');
  });

  it('writes the vault map’s default out, since nothing there means none', async () => {
    const patches = open({ meetingType: 'call' }, 'vault');
    within(<Setting descriptor={setting('vault', 'meetingType')} names="type" label="Meeting" />);
    fireEvent.click(await screen.findByText('Reset to default (meeting)'));
    await waitFor(() => expect(patches).toEqual([{ domain: 'vault', patch: { meetingType: 'meeting' } }]));
  });

  it('keeps what was typed when it can’t be saved, and says why', async () => {
    const patches = open({ dailyBudgetCents: 100 }, 'curator');
    within(<Setting descriptor={setting('curator', 'dailyBudgetCents')} />);
    const box = await screen.findByDisplayValue('1.00');
    fireEvent.change(box, { target: { value: 'much' } });
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText(/amount in dollars/)).toBeTruthy();
    expect((box as HTMLInputElement).value).toBe('much');
    expect(patches).toEqual([]);
  });

  it('tells a list left unset from one that is empty on purpose', async () => {
    const patches = open({ entityTypes: ['person', 'pet'] }, 'vault');
    within(<Setting descriptor={setting('vault', 'entityTypes')} />);
    await screen.findByDisplayValue(/pet/);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(patches).toEqual([{ domain: 'vault', patch: { entityTypes: null } }]));
    fireEvent.click(screen.getByText('Cancel'));
    fireEvent.click(screen.getByLabelText('None at all'));
    await waitFor(() => expect(patches[1]).toEqual({ domain: 'vault', patch: { entityTypes: [] } }));
  });

  it('calls a key set only where a reader shows it', async () => {
    const shown = async (extractors: object): Promise<string> => {
      vi.spyOn(engine, 'run').mockImplementation(async (name) => ({ data: (name === 'vault-stats' ? { extractors } : { settingsDir: 'Settings', domains: {} }) as never, warnings: [] }));
      forgetAnswers();
      render(<VaultProvider session={{ signedIn: true, curator: false, providers: [] }}><Connection /></VaultProvider>);
      const row = (await screen.findByText('Transcribing recordings')).closest('.wa-row')!.textContent!;
      cleanup();
      return row;
    };
    const audio = { id: 'deepgram-nova-3', mediaType: 'audio' };
    expect(await shown({ active: [audio], unavailable: [] })).toContain('Key set');
    expect(await shown({ active: [], unavailable: [{ ...audio, missingKey: 'DEEPGRAM_API_KEY' }] })).toContain('DEEPGRAM_API_KEY is not set');
    expect(await shown({ active: [], unavailable: [], disabled: [audio] })).toContain('Unknown');
  });

  it('doesn’t call an unread list of fallbacks empty', async () => {
    forgetAnswers();
    vi.spyOn(engine, 'run').mockRejectedValue(new Error('The Engine is away.'));
    vi.spyOn(curator, 'run').mockRejectedValue(new Error('The Curator is away.'));
    render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}><Health /></VaultProvider>);
    expect(await screen.findByText('The Curator is away.')).toBeTruthy();
    expect(screen.queryByText(/^None\./)).toBeNull();
  });

  it('names every note of a long list of adjusted values', async () => {
    const rows = Array.from({ length: 450 }, (_, i) => ({ id: i, timestamp: 0, time: '2026-12-01T10:00:00Z', node_id: `n${i}`, event_type: 'field-defaulted', details: { field: 'status', default_value: 'open' } }));
    forgetAnswers();
    vi.spyOn(engine, 'run').mockImplementation(async (name, args) => {
      const { node_ids: ids = [], offset = 0, limit = 0 } = (args ?? {}) as { node_ids?: string[]; offset?: number; limit?: number };
      return { data: (name === 'query-edits-log' ? { rows, truncated: false } : name === 'query-nodes' ? { nodes: ids.filter((id) => id !== 'n7').slice(offset, offset + limit).map((id) => ({ id, title: `Note ${id}` })), total: 449 } : { rows: [], truncated: false }) as never, warnings: [] };
    });
    render(<Files />);
    fireEvent.click(screen.getByText('Adjusted values'));
    expect(await screen.findByText('Note n449')).toBeTruthy();
    expect(screen.getAllByText('Deleted node')).toHaveLength(1);
  });

  it('never takes an emptied limit for no limit, and can put one back', async () => {
    const patches = open({ dailyBudgetCents: 250 }, 'curator');
    within(<Setting descriptor={setting('curator', 'dailyBudgetCents')} />);
    fireEvent.change(await screen.findByDisplayValue('2.50'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText(/For no limit, leave its line empty in the settings note/)).toBeTruthy();
    expect(patches).toEqual([]);
    cleanup();
    forgetAnswers();
    const later = open({ dailyBudgetCents: null }, 'curator');
    within(<Setting descriptor={setting('curator', 'dailyBudgetCents')} />);
    await screen.findByPlaceholderText('No limit');
    fireEvent.click(screen.getByText(/Reset to default/));
    await waitFor(() => expect(later).toEqual([{ domain: 'curator', patch: { dailyBudgetCents: 100 } }]));
  });

  it('switches a feature by its state', async () => {
    const patches = open({}, 'curator');
    const feature = { feature: 'journal', domain: 'curator', label: 'Journal', section: 'general', state: { id: 'on', label: 'On' }, states: [{ id: 'off', label: 'Off', settable: true }, { id: 'on', label: 'On', settable: true }], summary: 'an entry after every run', keys: ['journalEnabled'] } as FeatureRow;
    within(<Feature feature={feature} />);
    choose(screen.getByLabelText('Journal'), 'off');
    await waitFor(() => expect(patches).toEqual([{ domain: 'curator', feature: { id: 'journal', state: 'off' } }]));
  });
});
