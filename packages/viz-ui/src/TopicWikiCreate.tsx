import { useEffect, useRef } from 'react';
import type { TopicProposal, TopicWikiMatch } from '@vault/query-core';
import { useTopicWikiCreate, type TopicWikiCreateProps, type TopicWikiEnd, type TopicWikiTarget } from './use-topic-wiki-create.js';
import { BUILD_TIME, costLine, failedBuild, laneBusyWith, notApplied, notStartedYet, paidFrom, startsAfter, waitingInLane, type FailedBuild, whileItRuns } from './wiki-build-text.js';
import { BuildSent } from './BuildSent.js';
import { FailureDetails } from './FailureDetails.js';
import { Icon } from './icon.js';

const SUGGEST = 'Suggest a topic';
const COSTS = 'Uses the Curator\'s budget';

const CONFIDENCE: Record<TopicProposal['confidence'], string> = {
  high: 'Check the topic before you go on.',
  medium: 'Curator is only fairly sure about this topic, so check it.',
  low: 'Curator isn\'t sure about this topic, so check it.',
};

/** What the proposal found already in place. */
function matchText(match: TopicWikiMatch, canAdd: boolean): string {
  const paused = match.paused ? ' (paused)' : '';
  if (match.kind === 'project')
    return `The project wiki “${match.title}”${paused} seems to cover this already. You can still create a topic wiki.`;
  if (match.note_is_source) return `This is already a source of the topic wiki “${match.title}”${paused}.`;
  if (canAdd) return `The topic wiki “${match.title}”${paused} seems to cover this already. You can add this as a source, or create a new wiki.`;
  return `The topic wiki “${match.title}”${paused} seems to cover this already, but it has 20 sources, the most a wiki can have.`;
}

function outcome(ended: TopicWikiEnd | null, target: TopicWikiTarget | null): string | FailedBuild {
  if (!ended || !target) return '';
  const { title } = target;
  if (ended.kind === 'unchanged') return `Nothing changed: this is already a source of “${title}”.`;
  const { run } = ended;
  if (!run) return 'It ended, but no build is on record.';
  const create = target.action === 'create';
  // A paused wiki doesn't build again by itself: nothing retries a failed build. A rebuild on request does.
  // Nothing builds a paused wiki by itself, and a wiki made here is paused.
  const again = `To try again, open “${title}” and use the wiki panel.`;
  switch (run.outcome) {
    case 'written':
      return create
        ? `The wiki “${title}” was built.${costLine(run.cost_usd)} It is paused, so it changes only when you rebuild it or add a source.`
        : `This was added to “${title}”, and the wiki was rebuilt.${costLine(run.cost_usd)}`;
    case 'skipped_budget': return `${create ? 'The wiki was created' : `This was added to “${title}”`}, but today's Curator budget ran out before it was built.${costLine(run.cost_usd)} ${again}`;
    case 'error': {
      const reason = notApplied(run.error);
      if (reason) return `${create ? 'The wiki wasn\'t created' : 'It wasn\'t added'}: ${reason}`;
      const failed = failedBuild(run);
      return { ...failed, text: `${create ? 'The wiki was created, but its first build failed' : `This was added to “${title}”, but the rebuild failed`}. ${failed.text} ${again}` };
    }
    default: return `${create ? 'The wiki was created' : `This was added to “${title}”`}, but not built (${run.outcome.replaceAll('_', ' ')}).${costLine(run.cost_usd)}`;
  }
}

export function TopicWikiCreate(props: TopicWikiCreateProps) {
  const state = useTopicWikiCreate(props);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const { phase, noteTitle, proposal, target, status, ended, blocked, formError, error, nameProblem } = state;
  const match = proposal?.existing_wiki ?? null;
  const canAdd = !!proposal?.next.add_source;
  const editing = phase === 'proposal';
  const built = phase === 'finished' && ended?.kind === 'run' && ended.run?.outcome === 'written';
  const said = outcome(ended, target);
  const asking = !!proposal && (editing || phase === 'starting');
  return <section className="vp-dialog" aria-label="Create topic wiki">
    <h2 ref={heading} tabIndex={-1}>Create a topic wiki from “{noteTitle}”?</h2>
    {phase === 'checking' && <p role="status" className="vp-hint">Checking…</p>}
    {error && <p role="alert">{error}</p>}
    {phase === 'blocked' && blocked && <p role="alert">{blocked}</p>}
    {phase === 'ready' && <>
      <p>Curator suggests a topic for you to check, then builds a wiki on it from your notes and the web.
        The suggestion is one small paid call. {paidFrom(status)}</p>
      <p className="vp-free"><Icon name="b-circle-check" />{notStartedYet(SUGGEST)}</p>
    </>}
    {phase === 'proposing' && <p role="status">Suggesting a topic…</p>}
    {asking && <>
      <p>{CONFIDENCE[proposal.confidence]}</p>
      <label className="vp-topic-field">Topic
        <input type="text" value={state.topic} disabled={!editing} onChange={e => state.setTopic(e.target.value)} />
      </label>
      <label className="vp-topic-field">Brief
        <textarea rows={3} value={state.brief} disabled={!editing} onChange={e => state.setBrief(e.target.value)} />
      </label>
      {proposal.alternatives.length > 0 && <>
        <p>Other topics it could be:</p>
        <ul className="vp-topic-alternatives">
          {proposal.alternatives.map(alternative => <li key={alternative.topic}>
            <button disabled={!editing} onClick={() => state.pick(alternative)}>{alternative.topic}</button>
            {alternative.brief && <span> {alternative.brief}</span>}
          </li>)}
        </ul>
      </>}
      {match && <p>{matchText(match, canAdd)}</p>}
      {formError && <p role="alert">{formError}</p>}
      {nameProblem && <p>{nameProblem}</p>}
      <p className="vp-hint">The wiki is built once, then stays paused until you rebuild it.
        {canAdd ? ` Adding this to “${match!.title}” rebuilds that wiki instead.` : ''} {paidFrom(status)}</p>
    </>}
    {phase === 'starting' && <p role="status">Starting…</p>}
    {phase === 'running' && <BuildSent queued={!status?.in_progress || waitingInLane(status, target!.title)}>{waitingInLane(status, target!.title) || laneBusyWith(status, target!.title)
      ? startsAfter(status, target!.title)
      : BUILD_TIME.wiki}</BuildSent>}
    {phase === 'finished' && <div role="status"><p>{typeof said === 'string' ? said : said.text}</p>{typeof said !== 'string' && <FailureDetails raw={said.raw} />}</div>}
    {phase === 'running' && target && <p className="vp-hint">{whileItRuns(target.action === 'create' ? 'first topic wiki' : 'wiki')}</p>}
    <div className="vp-dialog-buttons">
      {(phase === 'unconfirmed' || (phase === 'running' && error)) && <button onClick={() => void state.retryStatus()}>Check status now</button>}
      <button onClick={props.onClose}>{phase === 'checking' || phase === 'ready' || editing ? 'Cancel' : 'Close'}</button>
      {phase === 'ready' && <button className="mod-cta" title={COSTS} onClick={() => void state.suggest()}><Icon name="b-coins" />{SUGGEST}</button>}
      {asking && <button className={canAdd ? '' : 'mod-cta'} title={COSTS} disabled={!editing || nameProblem !== null} onClick={() => void state.confirm('create')}>
        <Icon name="b-coins" />{canAdd ? 'Create a new wiki' : 'Create wiki'}
      </button>}
      {asking && canAdd && <button className="mod-cta" title={COSTS} disabled={!editing} onClick={() => void state.confirm('add')}>
        <Icon name="b-coins" />Add to “{match!.title}”
      </button>}
      {built && props.onOpenWiki && <button className="mod-cta" onClick={() => props.onOpenWiki!(target!.title)}>Open the wiki</button>}
    </div>
  </section>;
}
