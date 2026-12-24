import { describe, expect, it } from 'vitest';
import { BUILD_TIME, buildSent, failedBuild, notStartedYet, usd, whileItRuns, type BuildTarget } from '../src/wiki-build-text.js';

describe('one voice for every build dialog (#764)', () => {
  it('gives an honest time in one place: usually short, but sometimes 10 minutes or more', () => {
    expect(BUILD_TIME.wiki).toBe('It usually takes a few minutes, and sometimes 10 or more.');
    expect(BUILD_TIME.dossier).toBe('It usually takes a minute or two, and sometimes 10 or more.');
  });

  it('says before the paid click that nothing has started, naming the button that starts it', () => {
    expect(notStartedYet('Rebuild wiki')).toBe('This check was free. Nothing starts until you press “Rebuild wiki”.');
  });

  it('leads with whether it started or is queued, and that closing is safe, once the start is in', () => {
    expect(buildSent(false)).toBe('Started. You can close this; it keeps running.');
    expect(buildSent(true)).toBe('Queued. You can close this; it starts when its turn comes.');
  });

  it('says once what to expect while a build runs: where to look, and what a failure leaves and costs', () => {
    const cases: Array<[BuildTarget, string]> = [
      ['wiki', 'the wiki stays as it was'], ['first wiki', 'the wiki keeps an empty home page'], ['first topic wiki', 'the wiki stays in the list, with no pages'],
      ['dossier', 'the dossier stays as it was'], ['first dossier', 'its page says what happened'],
    ];
    for (const [target, leaves] of cases) {
      expect(whileItRuns(target)).toBe(`The wiki panel shows how it's going. If it fails, ${leaves}, and what it cost still counts toward today's budget.`);
    }
  });

  it('shows dollars and cents, and never a paid call as free', () => {
    expect([usd(0), usd(0.004), usd(0.08), usd(1), usd(12.345)]).toEqual(['$0.00', '$0.004', '$0.08', '$1.00', '$12.35']);
  });
});

describe('a failed build in words (#951)', () => {
  const said = (error: string | null, cost_usd: number | null = 0.08) => failedBuild({ error, cost_usd });

  it('says what happened, that nothing was written, and what it cost, keeping the message for Details', () => {
    const raw = 'planning: structured call failed (reason=malformed_json)';
    expect(said(raw)).toEqual({ text: 'The model’s answer couldn’t be used, so nothing was written. It cost $0.08.', raw });
  });

  it.each([
    ['home synthesis: synthesis output truncated at 32000 tokens (model x)', 'The model’s answer ran into its length limit, so nothing was written.'],
    ['page synthesis: Page synthesis failed for plan:2: request timed out', 'The model’s provider didn’t answer, so nothing was written.'],
    ['evidence: fetch failed', 'The Curator couldn’t read what the wiki is built from, so nothing was written.'],
    ['planning: 401 no auth credentials found', 'The model’s provider refused the call, so nothing was written.'],
    ['reconciliation: something odd', 'It stopped before it was done.'],
    // A write that failed partway may have saved some pages, so it doesn't say that nothing was.
    ['commit: commit failed: VERSION_CONFLICT', 'It stopped before it was done.'],
  ])('%s', (error, text) => expect(said(error, null)).toEqual({ text, raw: error }));

  it('keeps a sentence the Curator wrote for people, without the tool it names', () => {
    expect(said('The model refused to write the page, so nothing was written.')).toEqual({ text: 'The model refused to write the page, so nothing was written. It cost $0.08.', raw: null });
    expect(said('The Curator stopped before this build was done. It had spent at least $0.040 on model calls. It was not started again: curate-project-wiki with force: true rebuilds it.'))
      .toEqual({ text: 'The Curator stopped before this build was done. It had spent at least $0.040 on model calls. It was not started again.', raw: null });
  });

  it('says so when there is no message', () => expect(said(null, null)).toEqual({ text: 'It stopped before it was done.', raw: null }));
});
