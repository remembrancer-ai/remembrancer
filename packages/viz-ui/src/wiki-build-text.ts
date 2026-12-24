import type { WikiRebuildRun, WikiRebuildStatus } from '@vault/query-core';

/** Wording shared by the whole-wiki panels: rebuild (#372), create (#384) and the wiki panel (#545). */

/** A sum in dollars and cents; under a cent, to a tenth of one, so a paid call never reads as free. */
export const usd = (value: number): string => `$${value.toFixed(value > 0 && value < 0.01 ? 3 : 2)}`;

/** What a build makes: a wiki (project or topic) or a dossier. */
export type BuildKind = 'wiki' | 'dossier';

/**
 * How long a build takes, in one place for every build dialog and panel row (#764), so the numbers
 * change once. Each dialog used to say it its own way, and too short: a first dossier build on
 * production ran past 8 minutes against "a minute or two", and a build that answers in 10,000 to
 * 17,000 tokens on the home model, or waits its turn behind other work in Curator, takes 5–10 minutes
 * or more. Curator's tool replies say the same (`BUILD_TIME` in the Curator's `src/build-time.ts`).
 */
export const BUILD_TIME: Record<BuildKind, string> = {
  wiki: 'It usually takes a few minutes, and sometimes 10 or more.',
  dossier: 'It usually takes a minute or two, and sometimes 10 or more.',
};

/** What is being built, for what a failure leaves behind. */
export type BuildTarget = 'wiki' | 'first wiki' | 'first topic wiki' | 'dossier' | 'first dossier';

const FAILURE_LEAVES: Record<BuildTarget, string> = {
  wiki: 'the wiki stays as it was',
  'first wiki': 'the wiki keeps an empty home page',
  'first topic wiki': 'the wiki stays in the list, with no pages',
  dossier: 'the dossier stays as it was',
  'first dossier': 'its page says what happened',
};

/**
 * Said beside a dialog's paid button while it waits for it: a free check that passed was easy to take
 * for the build itself, and a dialog closed then started nothing.
 */
export function notStartedYet(button: string): string {
  return `This check was free. Nothing starts until you press “${button}”.`;
}

/**
 * Said first once Curator has a build (`BuildSent`): that it started, or waits its turn behind other
 * work, and that closing the dialog is safe. The same rule as `whileItRuns`: only once the start is in.
 */
export function buildSent(queued: boolean): string {
  return queued
    ? 'Queued. You can close this; it starts when its turn comes.'
    : 'Started. You can close this; it keeps running.';
}

/**
 * What to expect once a build is sent (#764), said once while it runs, the same way in every build
 * dialog: where to see how it stands, and what a failure leaves and costs (that closing is safe is
 * `buildSent`'s, said first). It promises no retry by itself: a failed wiki is held back from scheduled
 * builds, and those run only while Curator's wikiReconciliationMode is live (#544).
 * Show it only once the build has been sent and is running: before that, closing a dialog can stop
 * the request (the topic dialog reads the status first; Codex, #810), and after an unconfirmed start
 * nobody knows that it runs.
 */
export function whileItRuns(target: BuildTarget): string {
  return `The wiki panel shows how it's going. If it fails, ${FAILURE_LEAVES[target]}, and what it cost still counts toward today's budget.`;
}

/** A day in short form, "Nov 14", with the year when it isn't this one: for the wiki panel (#545). */
export const shortDay = (iso: string, now = new Date()): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, date.getFullYear() === now.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
};

/** What a build is paid from, with what is left of it today. */
export function paidFrom(status: WikiRebuildStatus | null): string {
  const { cap_usd: cap, remaining_usd: left } = status?.daily_budget ?? { cap_usd: null, remaining_usd: null };
  return cap === null || left === null ? 'Uses your model key.' : `Uses today’s Curator budget (${usd(left)} left).`;
}

/** What it cost, as a sentence to add, or nothing when there is no cost to name. */
export const costLine = (cost: number | null | undefined): string => (cost ? ` It cost ${usd(cost)}.` : '');

/** The steps of a wiki build that come before it writes a page. A failure's message starts with its step. */
const BEFORE_WRITING = /^(catalog|evidence|plann|validation|adjudicat|provenance preflight|page synthesis|home synthesis|preview)/;
const READING = /^(catalog|evidence|provenance preflight)/;

function failureReason(error: string): string | null {
  if (READING.test(error)) return 'The Curator couldn’t read what the wiki is built from';
  if (/truncat|output limit|cut off|max_tokens/i.test(error)) return 'The model’s answer ran into its length limit';
  if (/\b(401|402|403)\b|api key|unauthori[sz]ed|credit|spend limit/i.test(error)) return 'The model’s provider refused the call';
  if (/\b429\b|rate.?limit|\b5\d\d\b|overloaded|timed? ?out|ECONN|ENOTFOUND|fetch failed|socket|transport/i.test(error)) return 'The model’s provider didn’t answer';
  if (/structured call failed|synthesis failed|rejected|invalid|malformed|validation|unusable|empty/i.test(error)) return 'The model’s answer couldn’t be used';
  return null;
}

/** The Curator's sentences for people name a tool where they say how to go on; a screen has a button for it. */
const withoutTools = (text: string): string => text
  .replace(/ It was not started again: curate-project-wiki[^.]*\.$/, ' It was not started again.')
  .replace(/ If the wiki is registered now, curate-project-wiki[^.]*\.$/, '');

/** A sentence written for a person (a dossier's failure, a build a restart cut off), not a message from the code. */
const isSentence = (error: string): boolean => /^["“A-Z][^:]* [^:]*/.test(error) && /[.!]$/.test(error) && !/^[A-Z_]{4,}\b/.test(error);

/** A failed build in words: what went wrong, whether anything was written, and what it cost. `raw` is
 *  the Curator's own message where those words replace it, for a "Details" fold. */
export interface FailedBuild { text: string; raw: string | null }
export function failedBuild(run: Pick<WikiRebuildRun, 'error' | 'cost_usd'>): FailedBuild {
  const error = run.error?.trim() ?? '';
  const cost = /\$\d/.test(error) ? '' : costLine(run.cost_usd);
  if (!error) return { text: `It stopped before it was done.${cost}`, raw: null };
  if (/^NO_WIKI\b/.test(error)) return { text: `This project has no wiki yet. Create one from the project.${cost}`, raw: null };
  if (isSentence(error)) return { text: `${withoutTools(error)}${cost}`, raw: null };
  const nothing = BEFORE_WRITING.test(error) ? ', so nothing was written' : '';
  return { text: `${failureReason(error) ?? 'It stopped before it was done'}${nothing}.${cost}`, raw: error };
}

/** Why the Curator turned down a create or change on its turn, after it had replied that it was queued
 *  (#874): that run's error leads with NOT_APPLIED. Null for any other error, a failed build's too. */
export function notApplied(error: string | null): string | null {
  const lead = 'NOT_APPLIED: ';
  return error?.startsWith(lead) ? `${error.slice(lead.length).replace(/\.$/, '')}.` : null;
}

/** A Curator detail in plain words where it leads with a code a person can't act on. */
export function plainWikiDetail(project: string, detail: string): string {
  const reason = notApplied(detail);
  if (reason) return `Nothing was changed: ${reason}`;
  if (/^NO_WIKI\b/.test(detail))
    return `“${project}” has no wiki yet. Create one from the project.`;
  return detail;
}

/** A create-project-wiki refusal in plain words. Curator messages are mostly plain already; the
 *  codes below are the ones whose message doesn't say what to do. */
export function createRefusal(project: string, code: string, message: string): string {
  switch (code) {
    case 'NOT_A_PROJECT': return `“${project}” isn't a project, so it can't have a project wiki.`;
    case 'UNKNOWN_PROJECT':
      return `Curator can't find a project called “${project}”. If you just created or renamed it, try again in a moment.`;
    case 'TITLE_IN_USE':
      // The `<topic> Wiki` trap's sibling: one title, one wiki.
      return /renamed/.test(message)
        ? `The wiki of a renamed project still uses the name “${project}”. Create a wiki for that project under its new name first, then try again.`
        : `A topic wiki already uses the name “${project}”. Rename this project, or remove that wiki first.`;
    case 'FORBIDDEN': return 'This Curator token isn\'t allowed to create wikis. It needs the curate:read and curate:trigger scopes.';
    case 'NO_DB': return 'Curator can\'t create wikis while it runs without its database.';
    default: return message ? plainWikiDetail(project, message) : `Curator couldn't create it (${code}).`;
  }
}

/** Whether a build in flight still waits in the Curator's one lane: it runs under its wiki's title,
 *  so a build whose title isn't the lane's current one is queued behind other work. */
export const waitingInLane = (status: WikiRebuildStatus | null, title: string): boolean =>
  !!status?.in_progress && !!status.queue && status.queue.current !== title;

/** The Curator's own names for lane work that isn't a wiki or dossier build (`queue.enqueue` labels
 *  in `packages/curator/src`), in plain words. */
const LANE_WORK: Record<string, string> = {
  'memory-sweep': 'collecting facts from your notes',
  'conversation-sweep': 'collecting facts from your chats',
  'conversation-capture': 'saving notes from your chats',
  'org-sweep': 'giving nodes a type',
  'field-guess-sweep': 'filling empty fields',
  'link-sweep': 'adding links',
  reconcile: 'checking memories',
  'wiki status check': 'a status check',
  'dossier check': 'a status check',
  'Rebuild wiki page': 'a page rebuild',
  'remove dossier': 'the removal of a dossier',
  'follow project renames': 'a change to another wiki',
};

/** What runs in the lane, to say in a sentence: a build by its wiki's or dossier's title, in quotes,
 *  and anything else in plain words (#874: a create waited behind “memory-sweep”). */
function laneWork(label: string): string {
  if (Object.hasOwn(LANE_WORK, label)) return LANE_WORK[label]!;
  if (/^(create wiki|follow rename): /.test(label)) return 'a change to another wiki';
  if (/^(field fill|typing|subject|memory extraction) (run|preview|journal|undo)$/.test(label)) return 'a run you started';
  return `“${label}”`;
}

/** What a build of `title` started now would wait behind in the Curator's lane (#774), to say in a
 *  sentence: "other work" when the status doesn't name it. Null when the lane is free or running this
 *  wiki's own build. */
export function laneBusyWith(status: WikiRebuildStatus | null, title: string): string | null {
  const queue = status?.queue;
  if (!queue?.running || queue.current === title) return null;
  return queue.current ? laneWork(queue.current) : 'other work';
}

/** How a build or a create that waits its turn in the lane stands. Right after the start, the status is
 *  still the one read before it, which already names the work ahead. */
export function startsAfter(status: WikiRebuildStatus | null, title: string): string {
  const current = status?.queue?.current;
  return current && current !== title ? `It starts after ${laneWork(current)}.` : 'It starts after the work ahead of it.';
}

/** A propose-topic-wiki or create-or-update-wiki refusal in plain words (#387). The Curator's own
 *  messages are written for AI callers and name tools, so every known code gets its own sentence.
 *  `note` is the note's title; `topic` the wiki name sent, when there was one. */
export function topicRefusal(code: string, message: string, note: string, topic?: string): string {
  if (/^DAILY_BUDGET/.test(code))
    return 'Today\'s Curator budget doesn\'t cover this, so nothing was created. Try again tomorrow.';
  switch (code) {
    case 'NODE_IS_A_WIKI_PAGE':
      return `“${note}” is a wiki page. Start from a node the new wiki should be about.`;
    case 'NODE_HAS_A_WIKI': return `“${note}” already has a wiki.`;
    case 'TOO_LITTLE_TEXT': return `“${note}” has too little text to suggest a topic from. Add to it and try again.`;
    case 'NODE_NOT_FOUND':
      return `Curator can't find “${note}”. If you just created or renamed it, try again in a moment.`;
    case 'ENGINE_UNAVAILABLE': case 'REGISTRY_UNAVAILABLE':
      return 'Curator couldn\'t reach your vault just now, so nothing was created. Try again in a moment.';
    case 'MODEL_UNAVAILABLE':
      return 'The wiki planning model can\'t be used, so nothing was created. Check it under Settings, Models.';
    case 'INFERENCE_FAILED': return 'Curator couldn\'t suggest a topic this time. Nothing was created. Try again.';
    case 'PROVIDER_SPEND_LIMIT':
      return 'The model provider\'s spending limit is reached, so nothing was created. Try again after it resets.';
    case 'CURATOR_SHUTTING_DOWN': case 'SHUTTING_DOWN': return 'Curator is restarting. Nothing was changed; try again in a minute.';
    case 'WIKI_EXISTS': return `There is already a wiki called “${topic ?? ''}”. Choose another name.`;
    case 'WIKI_IS_A_PROJECT': return `A project's wiki is already called “${topic ?? ''}”. Choose another name.`;
    case 'TOPIC_IS_A_WIKI_PAGE':
      return `A wiki page is already called “${topic ?? ''}”. Choose another name.`;
    case 'SELF_SOURCE_NODE': return `“${note}” is one of that wiki's own pages, so it can't be a source of it. Nothing was changed.`;
    case 'INVALID_SOURCE_NODE': return `“${note}” is no longer in the vault, so it can't be a source. Nothing was changed.`;
    case 'TOO_MANY_SOURCE_NODES':
      return `“${topic ?? ''}” already has 20 sources, the most a wiki can have, so “${note}” can't be added. Nothing was changed.`;
    case 'FORBIDDEN': return 'This Curator token isn\'t allowed to create wikis. It needs the curate:read and curate:trigger scopes.';
    case 'NO_DB': return 'Curator can\'t create wikis while it runs without its database.';
    case 'CREATE_FAILED': return `Curator couldn't make the change${message ? `: ${message.replace(/\.$/, '')}` : ''}.`;
    default: return message || 'Curator couldn\'t do this. Nothing was changed.';
  }
}
