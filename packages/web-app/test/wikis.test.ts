import { afterEach, describe, expect, it, vi } from 'vitest';
import { rootName, stateOf, wikiRows } from '../src/pages/wikis.js';
import { keepPageRebuild, pageRebuild } from '../src/wiki/curator.js';
import { homesThatAre, lastTry, shownStatus } from '../src/wiki/runs.js';

const status = (over: object = {}) => ({ project_wikis: [], topics: [], control: { paused: [], corrections: [] }, ...over }) as Parameters<typeof wikiRows>[0];
const home = (id: string, of: unknown, fields: object = {}) => ({ id, title: `${id} Wiki`, fields: { wiki_for: of, ...fields } });

describe('the list of wikis', () => {

  it('reads the name of a note from a link, a path or either in a list', () => {
    for (const value of ['[[Acme]]', '[[Work/Acme|the client]]', 'Work/Acme.md', ['[[Acme]]'], 'Acme']) expect(rootName(value)).toBe('Acme');
    expect(rootName(null)).toBe('');
  });

  it('puts each registered wiki beside its home, and tells a dossier from what is left of a wiki', () => {
    const rows = wikiRows(status({
      project_wikis: [{ project: 'Atlas', root_node_id: 'p1', last_curated_at: null }],
      topics: [{ topic: 'Web forms', root_node_id: 't1', source: 'vault+web', cadence: '7d', brief: null, last_curated_at: null }],
      control: { paused: [{ project: 'Web forms', paused_at: '' }], corrections: [] },
    }), [home('h1', '[[Atlas]]', { wiki_status: 'behind' }), { ...home('h2', '[[Dana Whitfield]]', { wiki_status: 'current' }), title: 'Dana Whitfield Dossier' }, home('h4', '[[Old plan]]', { wiki_status: 'behind' }), home('h3', '[[Atlas]]', { wiki_parent: '[[h1]]' })]);
    expect(rows.map((row) => [row.kind, row.name, row.rootId, row.homeId, row.status, row.paused])).toEqual([
      ['Project', 'Atlas', 'p1', 'h1', 'behind', false],
      ['Topic', 'Web forms', 't1', null, null, true],
      ['Dossier', 'Dana Whitfield', null, 'h2', 'current', false],
      // Its registration is gone and its pages stayed: not a dossier.
      ['Removed', 'Old plan', null, 'h4', 'behind', false],
    ]);
  });

  it('says how a wiki stands', () => {
    expect(stateOf('failed', false)).toEqual({ text: 'Last build failed', tone: 'blocked' });
    expect(stateOf('current', true).text).toBe('Building now');
    expect(stateOf(null, false).text).toBe('Not built yet');
  });
});

it('calls a wiki failed, not up to date or behind, when its last build failed', () => {
  const failed = { outcome: 'error' } as never;
  expect([shownStatus('current', failed), shownStatus('behind', failed), shownStatus('paused', failed), shownStatus('current', undefined), shownStatus('behind', undefined), shownStatus(null, failed)]).toEqual(['failed', 'failed', 'paused', 'current', 'behind', null]);
});

it('says a build was skipped, not failed, when nothing was tried', () => {
  const run = (outcome: string) => ({ outcome, ts: new Date().toISOString() }) as never;
  expect([lastTry(undefined), lastTry(run('error')), lastTry(run('skipped_budget')), lastTry(run('skipped_paused'))]).toEqual(['—', 'failed just now', 'Not built: daily limit reached', 'Not built: paused']);
});

it('tells the wikis that failed from the ones that are behind, for Home', () => {
  const homes = [home('h1', '[[Atlas]]', { wiki_status: 'behind' }), home('h2', '[[Web forms]]', { wiki_status: 'behind' }), home('h3', '[[Old plan]]', { wiki_status: 'failed' }),
    { ...home('h4', '[[Dana Whitfield]]', { wiki_status: 'behind' }), title: 'Dana Whitfield Dossier' }];
  const now = status({ recent_runs: [{ project: 'Web forms', outcome: 'error', dry_run: 0 }, { project: 'Dana Whitfield Dossier', outcome: 'error', dry_run: 0 }, { project: 'Atlas', outcome: 'written', dry_run: 0 }] as never });
  expect([homesThatAre('failed', homes as never, now as never), homesThatAre('behind', homes as never, now as never)].map((rows) => rows.map((row) => row.id))).toEqual([['h2', 'h3', 'h4'], ['h1']]);
});

describe('a page rebuild started here', () => {
  afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });
  const request = (id: string) => ({ request_id: id, vault_namespace: 'v' }) as never;

  it('is forgotten only by the dialog that started it', () => {
    keepPageRebuild(request('one'));
    keepPageRebuild(request('two'));
    keepPageRebuild(null, 'one');
    expect(pageRebuild()?.request_id).toBe('two');
    keepPageRebuild(null, 'two');
    expect(pageRebuild()).toBeNull();
  });

  it('ignores what it cannot read', () => {
    localStorage.setItem('remembrancer.page-rebuild', '{not json');
    expect(pageRebuild()).toBeNull();
  });
});
