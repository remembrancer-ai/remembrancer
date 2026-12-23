import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { descriptorsFor, type FeatureRow, type SettingDescriptor } from '@vault/settings-registry';
import { keptFor } from '../src/activity/changes.js';
import { editWords, Files } from '../src/activity/files.js';
import { Health } from '../src/activity/health.js';
import { forgetAnswers } from '../src/lib/data.js';
import { changeText } from '../src/lib/format.js';
import { curator, engine, type ToolReply } from '../src/lib/server.js';
import { VaultProvider } from '../src/lib/vault.js';
import { Connection } from '../src/settings/connection.js';
import { Feature } from '../src/settings/features.js';
import { whyText } from '../src/settings/models.js';
import { Setting } from '../src/settings/setting.js';
import { fromText, keyLabel, movedWords, plain, save, toText } from '../src/settings/settings.js';
import { certainty, csv, groupName, rangeOf, report, reportArgs, type UsageGroup } from '../src/usage/report.js';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const setting = (domain: 'curator' | 'engine' | 'vault' | 'chat', key: string): SettingDescriptor => descriptorsFor(domain).find((descriptor) => descriptor.key === key)!;

describe('changes', () => {
  it('says what a tool did without the tool’s own shorthand', () => {
    expect(changeText('update-node query: updating 4 node(s)', 'update-node')).toBe('Changed 4 notes');
    expect(changeText('update-schema: recipe (+1/-0/~0 claims)', 'update-schema')).toBe('Changed type: recipe');
    expect(changeText('update-node: 1 field on \'Bean stew\'', 'update-node')).toBe('Changed: 1 field on \'Bean stew\'');
  });

  it('says how long an undo is still there', () => {
    const at = '2026-12-11T10:00:00Z';
    expect([keptFor(at, 24, Date.parse(at)), keptFor(at, 24, Date.parse(at) + 23.5 * 3_600_000), keptFor(at, 168, Date.parse(at)), keptFor(at, 1, Date.parse(at) + 3_700_000)]).toEqual(['24 h', '30 min', '7 days', 'about to expire']);
  });

  it('says what became of a value', () => {
    expect(editWords({ event_type: 'value-rejected', details: { field: 'due', rejected_value: 'soon', retained_value: null } })).toBe('due: soon doesn’t fit the field, so it holds nothing');
    expect(editWords({ event_type: 'fields-orphaned', details: { orphaned_fields: ['course', 'serves'] } })).toBe('No longer part of its type: course, serves');
    expect(editWords({ event_type: 'something-new', details: {} })).toBe('Something new');
  });
});

describe('usage', () => {
  const group = (over: Partial<UsageGroup>): UsageGroup => ({ events: 2, input_tokens: 10, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0, audio_seconds: 0, cost_usd: 0.5, provider_reported_usd: 0, estimated_usd: 0, unpriced_events: 0, incomplete_usage_events: 0, ...over });

  it('never calls an unknown cost free', () => {
    expect(certainty(group({ cost_usd: 0, unpriced_events: 2 }))).toBe('No price known');
    expect(certainty(group({ estimated_usd: 0.5, unpriced_events: 1 }))).toBe('Worked out from prices, 1 without a price');
    expect(certainty(group({ provider_reported_usd: 0.3, estimated_usd: 0.2 }))).toBe('Part billed, part worked out');
    expect(certainty(group({ cost_usd: 0 }))).toBe('Free');
  });

  it('writes names a spreadsheet reads as text, never as a formula', () => {
    const text = csv([group({ provider: 'x', model: 'a "b", c' }), group({ provider: 'x', model: '=1+1' }), group({ provider: 'x', model: '=SUM(1,2)' })], 'model').split('\r\n');
    expect(text[0]).toMatch(/^provider,model,events,/);
    expect(text[1]).toMatch(/^x,"a ""b"", c",2,/);
    expect(text[2]).toMatch(/^x,'=1\+1,2,/);
    expect(text[3]).toMatch(/^x,"'=SUM\(1,2\)",2,/);
    expect(groupName(group({ service: 'chat-web', purpose: 'title-generation' }), 'purpose')).toBe('Chat in the browser: title generation');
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
    expect([keyLabel(budget.key), toText(budget, 150)]).toEqual(['Daily budget', '1.50']);
    expect(fromText(budget, '2.35')).toEqual({ value: 235 });
    expect(fromText(budget, 'lots')).toHaveProperty('problem');
  });

  it('reads lists by line, and calls settings by the names on the page', () => {
    expect(fromText(setting('engine', 'excludeDirs'), 'Archive\n\n Old ')).toEqual({ value: ['Archive', 'Old'] });
    expect(plain('`topicEarlyRefreshEnabled` is off (#429), see getSettings')).toBe('“Topic early refresh enabled” is off, see getSettings');
    expect(plain('A daily cap. null removes the cap.')).toBe('A daily cap. An empty line in its note removes the cap.');
  });

  it('throws what the Engine only warned about', async () => {
    vi.spyOn(engine, 'run').mockResolvedValue({ data: { applied: [] } as never, warnings: [{ code: 'SETTINGS_INVALID_VALUE', message: 'dailyBudgetCents must be >= 1' }] });
    await expect(save('curator', { dailyBudgetCents: 0 })).rejects.toThrow('must be >= 1');
  });

  it('says what a change moved', () => {
    expect(movedWords({ model_jobs_moved: [{ job: 'a', label: 'Wiki planning', from: 'A', to: 'B' }, { job: 'b', label: 'Wiki pages', from: 'A', to: 'B' }] })).toBe('2 jobs run on B now.');
    expect(movedWords({ features_moved: [{ feature: 'f', label: 'F', summary: '', notices: ['memorySweepTypes is empty'] }] })).toBe('“Memory sweep types” is empty');
    expect(whyText({ source: 'inherited', inherited_from: 'model' } as never)).toContain('uses the model above');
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
    const select = await screen.findByLabelText('Journal model') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('Model A'));
    fireEvent.change(select, { target: { value: 'Model B' } });
    await waitFor(() => expect(patches).toEqual([{ domain: 'curator', patch: { journalModel: '[[Model B]]' } }]));
    expect(screen.getByText('Same as model')).toBeTruthy();
  });

  it('writes the vault map’s default out, since nothing there means none', async () => {
    const patches = open({ meetingType: 'call' }, 'vault');
    within(<Setting descriptor={setting('vault', 'meetingType')} names="type" label="Meeting" />);
    fireEvent.click(await screen.findByText('Put back the default, meeting'));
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
    expect(await shown({ active: [], unavailable: [], disabled: [audio] })).toContain('Not known');
  });

  it('doesn’t call an unread list of fallbacks empty', async () => {
    forgetAnswers();
    vi.spyOn(engine, 'run').mockRejectedValue(new Error('The Engine is away.'));
    vi.spyOn(curator, 'run').mockRejectedValue(new Error('The Curator is away.'));
    render(<VaultProvider session={{ signedIn: true, curator: true, providers: [] }}><Health /></VaultProvider>);
    expect(await screen.findByText('The Curator is away.')).toBeTruthy();
    expect(screen.queryByText(/^Nothing\./)).toBeNull();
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
    expect(screen.getAllByText('A note that is gone')).toHaveLength(1);
  });

  it('never takes an emptied limit for no limit, and can put one back', async () => {
    const patches = open({ dailyBudgetCents: 250 }, 'curator');
    within(<Setting descriptor={setting('curator', 'dailyBudgetCents')} />);
    fireEvent.change(await screen.findByDisplayValue('2.50'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText(/To have no limit at all, leave its line empty in the settings note/)).toBeTruthy();
    expect(patches).toEqual([]);
    cleanup();
    forgetAnswers();
    const later = open({ dailyBudgetCents: null }, 'curator');
    within(<Setting descriptor={setting('curator', 'dailyBudgetCents')} />);
    await screen.findByPlaceholderText('No limit');
    fireEvent.click(screen.getByText(/Put back the default/));
    await waitFor(() => expect(later).toEqual([{ domain: 'curator', patch: { dailyBudgetCents: 100 } }]));
  });

  it('switches a feature by its state', async () => {
    const patches = open({}, 'curator');
    const feature = { feature: 'journal', domain: 'curator', label: 'Journal', section: 'general', state: { id: 'on', label: 'On' }, states: [{ id: 'off', label: 'Off', settable: true }, { id: 'on', label: 'On', settable: true }], summary: 'an entry after every run', keys: ['journalEnabled'] } as FeatureRow;
    within(<Feature feature={feature} />);
    fireEvent.change(screen.getByLabelText('Journal'), { target: { value: 'off' } });
    await waitFor(() => expect(patches).toEqual([{ domain: 'curator', feature: { id: 'journal', state: 'off' } }]));
  });
});
